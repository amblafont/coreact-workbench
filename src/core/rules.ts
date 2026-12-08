import { sortRankMap } from './sorts';
import type { SortStore } from './sorts';
import {
    EqualityArtefact, artefactChildren, buildEqualityAdjacency,
    isEqualityConnected, processWhenReady, tryResolveDependencyPath
} from './artefact.svelte.ts';
import type { Artefact, Layer } from './artefact.svelte.ts';
import { Drawing } from './drawing.svelte.ts';

/**
 * Order artefacts by their sort's position in `SortStore.getSortNames()`, keeping
 * the given order among artefacts of the same sort.
 *
 * This is enough to satisfy the one requirement the pattern matcher has on
 * ordering: when an artefact is filled in, the artefacts it depends on are already
 * assigned, because any dependency's sort is declared before this artefact's sort.
 * Sorts cannot depend on themselves, so there is no ordering to fail here.
 */
export function orderPatternBySort(pattern: Artefact[], rank: Map<string, number>): Artefact[] {
    const rankOf = (a: Artefact): number => {
        const r = rank.get(a.sortName);
        return r === undefined ? Number.MAX_SAFE_INTEGER : r;
    };
    return pattern
        .map((artefact, i) => ({ artefact, i }))
        .sort((l, r) => rankOf(l.artefact) - rankOf(r.artefact) || l.i - r.i)
        .map(entry => entry.artefact);
}

export interface RuleApplication {
    matchedArtefacts: Map<Artefact, Artefact>;
    hostArtefacts: Set<Artefact>;
}

function extractEqualityConstraints(rule: Drawing): Array<{ children: Artefact[] }> {
    const rootLayerIds = rule.getAllLayers()
        .filter(l => l.parentId === null)
        .map(l => l.id);
    return rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && rootLayerIds.includes(a.layerId))
        .map(a => ({
            children: artefactChildren(a)
        }))
        .filter(c => c.children.length >= 2);
}

function findRuleApplicationsInternal(
    host: Drawing,
    sortStore: SortStore,
    sortRank: Map<string, number>,
    patternArts: Artefact[],
    equalityConstraints: Array<{ children: Artefact[] }>,
    options: Required<MatchOptions>,
    maxApplications = Infinity
): RuleApplication[] {
    const { injective, flexible, mustInvolve } = options;
    const resultLimit = Number.isFinite(maxApplications) && maxApplications > 0
        ? Math.floor(maxApplications)
        : Infinity;

    // Applied before deduplication: with flexible matching, the representative
    // kept for an equivalence class must itself be one that involves every
    // required artefact.
    const involvesAll = (result: RuleApplication): boolean =>
        mustInvolve.every(a => result.hostArtefacts.has(a));

    if (patternArts.length === 0) {
        const empty: RuleApplication = { matchedArtefacts: new Map(), hostArtefacts: new Set() };
        return involvesAll(empty) ? [empty] : [];
    }

    const patternSet = new Set<Artefact>(patternArts);
    const applicableConstraints = equalityConstraints
        .filter(c => c.children.every(child => patternSet.has(child)));

    const rootLayerIds = host.getAllLayers()
        .filter(l => l.parentId === null)
        .map(l => l.id);
    const hostCandidates = host.getArtefacts().filter(a => rootLayerIds.includes(a.layerId));
    const candidatesBySort = new Map<string, Artefact[]>();
    for (const cand of hostCandidates) {
        let list = candidatesBySort.get(cand.sortName);
        if (!list) {
            list = [];
            candidatesBySort.set(cand.sortName, list);
        }
        list.push(cand);
    }
    const candidatesOf = (a: Artefact): Artefact[] => candidatesBySort.get(a.sortName) ?? [];

    // Push the artefact filter into the search. A result's `hostArtefacts` is
    // exactly the union, over assigned slots, of the candidate itself and the
    // candidate's declared dependencies. `coveredCount` tracks what the current
    // branch already contributes; `covererCount` tracks how many unassigned slots
    // could still contribute each required artefact. When the filter is empty
    // this whole block is inert, so the unfiltered path (including auto-apply)
    // is unchanged.
    const requiredList = [...new Set(mustInvolve)];
    const hasRequirements = requiredList.length > 0;
    const requiredIndex = new Map<Artefact, number>();
    requiredList.forEach((a, ri) => requiredIndex.set(a, ri));
    const covBuf: number[] = [];
    const coverageIndices = (a: Artefact, cand: Artefact, out: number[]): void => {
        out.length = 0;
        const add = (art: Artefact | undefined): void => {
            if (art === undefined) return;
            const ri = requiredIndex.get(art);
            if (ri !== undefined && !out.includes(ri)) out.push(ri);
        };
        add(cand);
        for (const k of Object.keys(a.dependencies)) add(cand.dependencies[k]);
    };

    const coveredCount = new Array<number>(requiredList.length).fill(0);
    const covererCount = new Array<number>(requiredList.length).fill(0);
    const coverageBySlot = new Map<Artefact, number[]>();
    if (hasRequirements) {
        for (const a of patternArts) {
            const canCover = new Set<number>();
            for (const cand of candidatesOf(a)) {
                coverageIndices(a, cand, covBuf);
                for (const ri of covBuf) canCover.add(ri);
            }
            const indices = [...canCover];
            coverageBySlot.set(a, indices);
            for (const ri of indices) covererCount[ri]++;
        }
        for (let ri = 0; ri < requiredList.length; ri++) {
            // No slot can ever bring this artefact into hostArtefacts.
            if (covererCount[ri] === 0) return [];
        }
    }

    const assignment = new Map<Artefact, Artefact>();
    const used = new Set<Artefact>();

    // A dependent may now be assigned before the artefacts it depends on. When
    // that happens, record where its dependency images must land and check those
    // forward constraints when the dependency slots are assigned. This is what
    // lets scarce, highly constraining sorts (isProd, Triangle, ...) be searched
    // first instead of enumerating a huge prefix of Vertex/Edge assignments.
    interface ForwardConstraint { required: Artefact }
    const constraints = new Map<Artefact, ForwardConstraint[]>();

    // Equality-adjacency graphs are host-invariant during a single match run, so
    // build each once per layer and reuse it instead of rebuilding on every check.
    const areEqualMemo = new Map<string, Map<Artefact, Set<Artefact>>>();
    const hostAreEqual = (a: Artefact, b: Artefact, layerId: string): boolean => {
        if (a === b) return true;
        let adj = areEqualMemo.get(layerId);
        if (!adj) {
            adj = buildEqualityAdjacency(host, layerId);
            areEqualMemo.set(layerId, adj);
        }
        return isEqualityConnected(adj, a, b);
    };

    const matchesHost = (cand: Artefact, required: Artefact, layerId: string): boolean =>
        cand === required || (flexible && hostAreEqual(cand, required, layerId));

    // Sort equations are semantic constraints, so they are checked for every
    // candidate regardless of the flexible-matching option.
    interface EquationEndpoint { pattern: Artefact; path: string[] }
    interface EquationCandidateCheck { endpoints: EquationEndpoint[] }
    const equationChecks = new Map<Artefact, EquationCandidateCheck[]>();
    for (const a of patternArts) {
        const def = sortStore.getSort(a.sortName);
        if (!def || def.equations.length === 0) continue;
        equationChecks.set(a, def.equations.map(equation => ({
            endpoints: equation.paths.map(path => ({ pattern: tryResolveDependencyPath(a, path)!, path }))
        })));
    }

    const hostEndpoint = (cand: Artefact, check: EquationCandidateCheck): Array<Artefact | undefined> =>
        check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));

    const checkSortEquations = (
        a: Artefact,
        cand: Artefact,
        images: Map<Artefact, Artefact>,
        partial = true
    ): boolean => {
        for (const check of equationChecks.get(a) ?? []) {
            const hosts = hostEndpoint(cand, check);
            if (hosts.some(host => host === undefined)) return false;
            const values = check.endpoints.map(endpoint => {
                if (!patternSet.has(endpoint.pattern)) return endpoint.pattern;
                return images.get(endpoint.pattern);
            });
            if (values.some(value => value === undefined)) {
                if (!partial) return false;
                continue;
            }
            for (let i = 1; i < values.length; i++) {
                if (!hostAreEqual(hosts[0]!, values[0]!, cand.layerId)) return false;
                if (!hostAreEqual(hosts[0]!, hosts[i]!, cand.layerId)) return false;
                if (!hostAreEqual(values[0]!, values[i]!, cand.layerId)) return false;
            }
        }
        return true;
    };

    const candidateIsAllowed = (a: Artefact, cand: Artefact): boolean => {
        if (injective && used.has(cand)) return false;
        for (const constraint of constraints.get(a) ?? []) {
            if (!matchesHost(cand, constraint.required, cand.layerId)) return false;
        }
        for (const [k, dep] of Object.entries(a.dependencies)) {
            if (!patternSet.has(dep)) continue;
            const hostDep = cand.dependencies[k];
            if (hostDep === undefined) return false;
            const img = assignment.get(dep);
            if (img !== undefined && !matchesHost(hostDep, img, cand.layerId)) return false;
        }
        return checkSortEquations(a, cand, assignment);
    };

    interface Choice { cand: Artefact; cov: number[] }
    const feasibleChoices = (a: Artefact): Choice[] => {
        const choices: Choice[] = [];
        for (const cand of candidatesOf(a)) {
            if (!candidateIsAllowed(a, cand)) continue;
            let cov: number[] = [];
            if (hasRequirements) {
                coverageIndices(a, cand, covBuf);
                let ok = true;
                for (let ri = 0; ri < requiredList.length; ri++) {
                    // If this slot is the last unassigned coverer of `ri`, the
                    // candidate must cover it now. A different slot being the
                    // sole coverer must not constrain this slot's candidates.
                    if (coveredCount[ri] === 0
                        && covererCount[ri] === 1
                        && coverageBySlot.get(a)?.includes(ri)
                        && !covBuf.includes(ri)) {
                        ok = false;
                        break;
                    }
                }
                if (!ok) continue;
                cov = covBuf.slice();
            }
            choices.push({ cand, cov });
        }
        return choices;
    };

    // Deduplicate as results are found, so the search can stop as soon as the
    // caller's limit is reached without materialising the remaining matches.
    // Keeping the first representative of each equivalence class preserves the
    // order of the unbounded result list.
    const uniqueResults: RuleApplication[] = [];
    const addUniqueResult = (result: RuleApplication): boolean => {
        if (!involvesAll(result)) return false;
        if (!uniqueResults.some(u => applicationsEquivalent(hostAreEqual, patternSet, result, u, flexible))) {
            uniqueResults.push(result);
        }
        return uniqueResults.length >= resultLimit;
    };
    let limitReached = false;

    const checkEqualityConstraints = (): boolean => {
        for (const c of applicableConstraints) {
            const imgs: Artefact[] = [];
            for (const child of c.children) {
                const img = assignment.get(child);
                if (!img) return false;
                imgs.push(img);
            }
            for (let i = 1; i < imgs.length; i++) {
                if (!hostAreEqual(imgs[0], imgs[i], imgs[0].layerId)) {
                    return false;
                }
            }
        }
        for (const [a, cand] of assignment) {
            if (!checkSortEquations(a, cand, assignment, false)) return false;
        }
        return true;
    };

    const backtrack = (): void => {
        if (limitReached) return;

        if (hasRequirements) {
            for (let ri = 0; ri < requiredList.length; ri++) {
                if (coveredCount[ri] === 0 && covererCount[ri] === 0) return;
            }
        }

        // Most-constrained-first: assigning a scarce, highly constraining slot
        // early forces its dependencies and prunes whole branches at once.
        let next: Artefact | null = null;
        let nextChoices: Choice[] = [];
        let bestSize = Infinity;
        let bestScore = -Infinity;
        for (const a of patternArts) {
            if (assignment.has(a)) continue;
            const choices = feasibleChoices(a);
            if (choices.length === 0) return;
            let depCount = 0;
            for (const dep of Object.values(a.dependencies)) if (patternSet.has(dep)) depCount++;
            const score = depCount * 100000 + (sortRank.get(a.sortName) ?? -1);
            if (choices.length < bestSize || (choices.length === bestSize && score > bestScore)) {
                bestSize = choices.length;
                bestScore = score;
                next = a;
                nextChoices = choices;
            }
        }

        if (!next) {
            if (checkEqualityConstraints()) {
                const hostArtefacts = new Set<Artefact>();
                for (const cand of assignment.values()) hostArtefacts.add(cand);
                for (const [a, cand] of assignment) {
                    for (const [k] of Object.entries(a.dependencies)) {
                        const hostDep = cand.dependencies[k];
                        if (hostDep !== undefined) {
                            hostArtefacts.add(hostDep);
                        }
                    }
                }
                if (addUniqueResult({ matchedArtefacts: new Map(assignment), hostArtefacts })) {
                    limitReached = true;
                }
            }
            return;
        }

        const a = next;
        const aCoverage = coverageBySlot.get(a) ?? [];
        // Candidates that are equality-connected for this slot produce duplicate
        // applications (when flexible), and the dedupe collapses them by equality
        // anyway, so in flexible mode explore a single representative per
        // equality class. The coverage kept alongside each representative is
        // part of the dedup key: a candidate that is the only one covering a
        // required artefact must not be discarded as a duplicate.
        const triedCandidates: Artefact[] = [];
        const triedCoverages: number[][] = [];
        for (const { cand, cov } of nextChoices) {
            if (limitReached) break;

            if (flexible) {
                let skip = false;
                for (let ti = 0; ti < triedCandidates.length; ti++) {
                    const tried = triedCandidates[ti];
                    if (!hostAreEqual(tried, cand, cand.layerId)) continue;
                    // Guard against unvalidated equality artefacts: only treat two
                    // candidates as interchangeable when their dependency graphs
                    // agree up to equality as well.
                    const triedDeps = tried.dependencies;
                    const candDeps = cand.dependencies;
                    const triedKeys = Object.keys(triedDeps);
                    if (triedKeys.length === Object.keys(candDeps).length) {
                        let depsEqual = true;
                        for (const k of triedKeys) {
                            const tv = triedDeps[k];
                            const cv = candDeps[k];
                            if (tv === undefined || cv === undefined || !hostAreEqual(tv, cv, cand.layerId)) {
                                depsEqual = false;
                                break;
                            }
                        }
                        // Coverage uses object identity, not provable equality, so
                        // an equal-class representative can miss a required
                        // artefact that this candidate covers. Keep both in that
                        // case; the leaf dedup still collapses equivalent results.
                        if (depsEqual && cov.every(ri => triedCoverages[ti].includes(ri))) {
                            skip = true;
                        }
                    }
                    if (skip) break;
                }
                if (skip) continue;
                triedCandidates.push(cand);
                triedCoverages.push(cov);
            }

            const added: Array<{ dep: Artefact; constraint: ForwardConstraint }> = [];
            for (const [k, dep] of Object.entries(a.dependencies)) {
                if (!patternSet.has(dep) || assignment.has(dep)) continue;
                const constraint: ForwardConstraint = { required: cand.dependencies[k]! };
                let list = constraints.get(dep);
                if (!list) {
                    list = [];
                    constraints.set(dep, list);
                }
                list.push(constraint);
                added.push({ dep, constraint });
            }
            for (const check of equationChecks.get(a) ?? []) {
                const hosts = hostEndpoint(cand, check);
                check.endpoints.forEach((endpoint, index) => {
                    const host = hosts[index];
                    if (!host || !patternSet.has(endpoint.pattern) || assignment.has(endpoint.pattern)) return;
                    const constraint: ForwardConstraint = { required: host };
                    let list = constraints.get(endpoint.pattern);
                    if (!list) {
                        list = [];
                        constraints.set(endpoint.pattern, list);
                    }
                    list.push(constraint);
                    added.push({ dep: endpoint.pattern, constraint });
                });
            }

            assignment.set(a, cand);
            used.add(cand);
            if (hasRequirements) {
                for (const ri of aCoverage) covererCount[ri]--;
                for (const ri of cov) coveredCount[ri]++;
            }
            backtrack();
            if (hasRequirements) {
                for (const ri of cov) coveredCount[ri]--;
                for (const ri of aCoverage) covererCount[ri]++;
            }
            used.delete(cand);
            assignment.delete(a);
            for (const { dep, constraint } of added) {
                const list = constraints.get(dep)!;
                const index = list.indexOf(constraint);
                if (index >= 0) list.splice(index, 1);
                if (list.length === 0) constraints.delete(dep);
            }
            if (limitReached) return;
        }
    };

    backtrack();
    return uniqueResults;
}

function applicationsEquivalent(
    areEqual: (a: Artefact, b: Artefact, layerId: string) => boolean,
    patternSet: Set<Artefact>,
    a: RuleApplication,
    b: RuleApplication,
    flexible: boolean
): boolean {
    for (const p of patternSet) {
        const img1 = a.matchedArtefacts.get(p);
        const img2 = b.matchedArtefacts.get(p);
        if (!img1 || !img2) return false;
        if (flexible ? img1 !== img2 && !areEqual(img1, img2, img1.layerId) : img1 !== img2) return false;
    }
    return true;
}

function validateRuleDrawing(rule: Drawing): void {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be used as a rule.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }
}

function findRootRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: Required<MatchOptions>,
    maxApplications = Infinity
): RuleApplication[] {
    const rootLayers = rule.getAllLayers().filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const rootArts = rule.getArtefacts().filter(a => a.sortName !== "Equality" && a.layerId === root.id);
    return findRuleApplicationsInternal(host, rule.sortStore, sortRankMap(rule.sortStore), rootArts, extractEqualityConstraints(rule), options, maxApplications);
}

export function filterRedundantRuleApplications(rule: Drawing, host: Drawing, applications: RuleApplication[]): RuleApplication[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return applications;
    }
    const ruleRoot = rootLayers[0];
    const effectArts = rule.getArtefacts().filter(a => a.layerId !== ruleRoot.id);
    if (effectArts.length === 0) {
        return applications.length > 0 ? [applications[0]] : [];
    }

    const effectLayers = layers.filter(l => l.parentId !== null);
    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);

    const seenKeys = new Set<string>();
    const filtered: RuleApplication[] = [];

    // Assign a consistent unique identifier to each host artefact object within this call
    const hostIdMap = new WeakMap<Artefact, number>();
    let nextHostId = 0;
    const getHostKey = (art: Artefact) => {
        let id = hostIdMap.get(art);
        if (id === undefined) {
            id = nextHostId++;
            hostIdMap.set(art, id);
        }
        return `H${id}`;
    };

    for (const app of applications) {
        try {
            const memo = new Map<Artefact, string>();
            const resolve = (a: Artefact): string | null => {
                if (a.layerId === ruleRoot.id) {
                    const img = app.matchedArtefacts.get(a);
                    return img ? getHostKey(img) : null;
                }
                const cached = memo.get(a);
                if (cached !== undefined) return cached;

                if (a instanceof EqualityArtefact) {
                    const childKeys: string[] = [];
                    for (const child of a.children) {
                        const ck = resolve(child);
                        if (ck !== null) childKeys.push(ck);
                    }
                    const unique = Array.from(new Set(childKeys));
                    if (unique.length < 2) {
                        memo.set(a, "\u0000SKIP");
                        return null;
                    }
                    unique.sort();
                    const key = `E|${JSON.stringify(a.data)}|[${unique.join(",")}]`;
                    memo.set(a, key);
                    return key;
                }

                const resolvedDeps: string[] = [];
                // Sort dependency keys for deterministic serialization
                const depEntries = Object.entries(a.dependencies).sort((x, y) => x[0].localeCompare(y[0]));
                for (const [k, dep] of depEntries) {
                    const dk = resolve(dep);
                    resolvedDeps.push(`${k}=${dk ?? "?"}`);
                }

                const key = `${a.sortName}|${JSON.stringify(a.data)}|[${resolvedDeps.join(",")}]`;
                memo.set(a, key);
                return key;
            };

            const layerKeys: string[] = [];
            for (const layer of effectLayers) {
                const layerArts = rule.getArtefacts().filter(a => a.layerId === layer.id && a.sortName !== "Equality");
                // The resolved host root target for this layer
                const hostRootId = resolveHostRootId(ruleRoot, layerArts, app.matchedArtefacts, hostRoots);

                const artsInLayer = effectArts.filter(a => a.layerId === layer.id);
                const artKeys: string[] = [];
                for (const a of artsInLayer) {
                    const ak = resolve(a);
                    if (ak !== null && ak !== "\u0000SKIP") {
                        artKeys.push(ak);
                    }
                }
                artKeys.sort();
                layerKeys.push(`L[${hostRootId}]{${artKeys.join(";")}}`);
            }
            layerKeys.sort();
            const effectKey = layerKeys.join("||");

            if (!seenKeys.has(effectKey)) {
                seenKeys.add(effectKey);
                filtered.push(app);
            }
        } catch {
            // If resolution (e.g. resolveHostRootId throwing) fails for this application,
            // treat it as unique so it passes through without being incorrectly hidden.
            filtered.push(app);
        }
    }

    return filtered;
}

export function filterNoProgressRuleApplications(rule: Drawing, host: Drawing, applications: RuleApplication[]): RuleApplication[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return applications;
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length === 0) {
        return applications;
    }

    // The conclusion layer is the unique child of the rule root whose artefacts are
    // re-created in the host root layer when the rule is applied. For first-order rules
    // this is the single child layer; for second-order rules it is the child layer with
    // no children of its own (mirroring applySecondOrderRule).
    const conclusionLayer = childLayers.length === 1
        ? childLayers[0]
        : childLayers.find(child => !layers.some(l => l.parentId === child.id));
    if (!conclusionLayer) {
        return applications;
    }

    const patternArts = rule.getArtefacts()
        .filter(a => a.sortName !== "Equality" && a.layerId === conclusionLayer.id);

    const hostRootLayerIds = host.getAllLayers()
        .filter(l => l.parentId === null)
        .map(l => l.id);
    const hostRootArts = host.getArtefacts().filter(a => hostRootLayerIds.includes(a.layerId));

    const patternSet = new Set<Artefact>(patternArts);

    const conclusionEqualities = rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && a.layerId === conclusionLayer.id);

    const sortRank = sortRankMap(rule.sortStore);

    // Equality-adjacency graphs are host-invariant during a single filter run, so
    // build each once per layer and reuse it instead of rebuilding on every check.
    const areEqualMemo = new Map<string, Map<Artefact, Set<Artefact>>>();
    const hostAreEqual = (a: Artefact, b: Artefact, layerId: string): boolean => {
        if (a === b) return true;
        let adj = areEqualMemo.get(layerId);
        if (!adj) {
            adj = buildEqualityAdjacency(host, layerId);
            areEqualMemo.set(layerId, adj);
        }
        return isEqualityConnected(adj, a, b);
    };

    const filtered: RuleApplication[] = [];
    for (const app of applications) {
        try {
            if (applicationMakesProgress(hostAreEqual, sortRank, ruleRoot, patternArts, patternSet, conclusionEqualities, app, hostRootArts)) {
                filtered.push(app);
            }
        } catch {
            // If determining progress fails for this application, keep it so it is
            // not incorrectly hidden.
            filtered.push(app);
        }
    }
    return filtered;
}

function applicationMakesProgress(
    hostAreEqual: (a: Artefact, b: Artefact, layerId: string) => boolean,
    sortRank: Map<string, number>,
    ruleRoot: Layer,
    patternArts: Artefact[],
    patternSet: Set<Artefact>,
    conclusionEqualities: Artefact[],
    app: RuleApplication,
    hostRootArts: Artefact[]
): boolean {
    const assignment = new Map<Artefact, Artefact>();

    // A conclusion witness assigns every conclusion artefact to a host root artefact
    // whose dependencies agree up to provable equality. The conclusion is already
    // present in the host when such a witness also satisfies every conclusion
    // equality: applying the rule then only re-creates what is already there, so it
    // makes no progress.
    //
    // The equalities are therefore checked at the leaf of the search below, and the
    // search keeps backtracking until it finds a fully satisfying witness. Deciding
    // from whichever witness the search reached first would make the verdict depend
    // on the host's artefact order rather than on the rule and the host.
    const conclusionAlreadyHolds = (): boolean => {
        for (const eq of conclusionEqualities) {
            const resolved: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                let img: Artefact | undefined;
                if (patternSet.has(child)) {
                    img = assignment.get(child);
                } else if (child.layerId === ruleRoot.id) {
                    img = app.matchedArtefacts.get(child);
                }
                if (!img) {
                    return false;
                }
                resolved.push(img);
            }
            const hostRootId = hostRootLayerIdOf(resolved);
            for (let i = 0; i < resolved.length; i++) {
                for (let j = i + 1; j < resolved.length; j++) {
                    if (resolved[i] !== resolved[j] && !hostAreEqual(resolved[i], resolved[j], hostRootId)) {
                        return false;
                    }
                }
            }
        }
        return true;
    };

    const ordered = orderPatternBySort(patternArts, sortRank);

    const backtrack = (i: number): boolean => {
        if (i === ordered.length) {
            return conclusionAlreadyHolds();
        }
        const a = ordered[i];
        for (const cand of hostRootArts) {
            if (cand.sortName !== a.sortName) continue;

            let ok = true;
            for (const [k, dep] of Object.entries(a.dependencies)) {
                const candDep = cand.dependencies[k];
                if (candDep === undefined) {
                    ok = false;
                    break;
                }
                let expected: Artefact | undefined;
                if (patternSet.has(dep)) {
                    expected = assignment.get(dep);
                } else if (dep.layerId === ruleRoot.id) {
                    expected = app.matchedArtefacts.get(dep);
                } else {
                    ok = false;
                    break;
                }
                if (!expected) {
                    ok = false;
                    break;
                }
                if (candDep !== expected && !hostAreEqual(candDep, expected, cand.layerId)) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;

            assignment.set(a, cand);
            if (backtrack(i + 1)) {
                return true;
            }
            assignment.delete(a);
        }
        return false;
    };

    // If no conclusion witness satisfies every conclusion equality, then either some
    // conclusion artefact is missing from the host root layer or the conclusion's
    // equality artefacts would assert something new. Either way the match makes
    // progress.
    return !backtrack(0);
}

function hostRootLayerIdOf(artefacts: Artefact[]): string {
    return artefacts.length > 0 ? artefacts[0].layerId : "root";
}

function cloneDrawing(host: Drawing): { clone: Drawing; origToClone: Map<Artefact, Artefact> } {
    const clone = new Drawing(host.sortStore);
    clone.clear(false);
    const origToClone = new Map<Artefact, Artefact>();

    // Restore layers in parent-before-child order.
    processWhenReady(
        host.getAllLayers(),
        l => l.parentId === null || clone.getLayer(l.parentId) !== undefined,
        l => {
            clone.addLayer(l.id, l.name, l.parentId, l.color, l.colorEnabled, l.visible);
        },
        () => {
            throw new Error("Consistency Check Failed: Could not restore layer hierarchy while cloning drawing.");
        }
    );

    // Restore artefacts in dependency order.
    processWhenReady(
        host.getArtefacts(),
        a => Object.values(a.dependencies).every(dep => origToClone.has(dep)),
        a => {
            if (a.sortName === "Equality") {
                const children = artefactChildren(a)
                    .map(c => origToClone.get(c))
                    .filter((c): c is Artefact => c !== undefined);
                const uniqueChildren = Array.from(new Set(children));
                if (uniqueChildren.length >= 2) {
                    const deps: Record<string, Artefact> = {};
                    uniqueChildren.forEach((c, i) => { deps[`${i}`] = c; });
                    const copy = clone.adoptArtefact(
                        a.id,
                        a.sortName,
                        deps,
                        JSON.parse(JSON.stringify(a.data)),
                        a.layerId
                    );
                    origToClone.set(a, copy);
                }
            } else {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const copy = origToClone.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    copiedDeps[key] = copy;
                }
                const copy = clone.adoptArtefact(a.id, a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), a.layerId);
                origToClone.set(a, copy);
            }
        },
        () => {
            throw new Error("Consistency Check Failed: Could not resolve dependencies while cloning drawing.");
        }
    );

    return { clone, origToClone };
}

export function getFirstOrderStatementChildLayer(drawing: Drawing): Layer | null {
    // A first-order statement has exactly two layers: a root layer and one
    // child layer of that root, with no other layers.
    const layers = drawing.getAllLayers();
    if (layers.length !== 2) {
        return null;
    }
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return null;
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length !== 1) {
        return null;
    }
    return childLayers[0];
}

/**
 * An equality rule is a first-order rule whose child layer holds only equality
 * artefacts: applying it asserts new equalities between host artefacts and
 * creates no other artefact. The child layer must be non-empty, so a rule with
 * an empty conclusion is not an equality rule (applying it would be a no-op).
 */
export function isEqualityRule(rule: Drawing): boolean {
    if (!rule.isRule) {
        return false;
    }
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return false;
    }
    const childLayers = layers.filter(l => l.parentId === rootLayers[0].id);
    if (childLayers.length !== 1) {
        return false;
    }
    const childArts = rule.getArtefacts().filter(a => a.layerId === childLayers[0].id);
    return childArts.length > 0 && childArts.every(a => a.sortName === "Equality");
}

export function computeProved(drawing: Drawing): boolean {
    const child = getFirstOrderStatementChildLayer(drawing);
    if (!child) {
        return false;
    }
    try {
        return drawing.checkLayerProvable(child.id).provable;
    } catch {
        return false;
    }
}

export function filterSolvesGoalRuleApplications(rule: Drawing, host: Drawing, applications: RuleApplication[]): RuleApplication[] {
    // The filter only applies to a drawing consisting of a root layer with a single
    // child layer and no other layers.
    const child = getFirstOrderStatementChildLayer(host);
    if (!child) {
        return applications;
    }

    // The conclusion layer is the unique root child whose artefacts are re-created
    // in the host root when the rule is applied (single child for first-order rules,
    // leaf child for second-order rules; mirrors filterNoProgressRuleApplications).
    const ruleLayers = rule.getAllLayers();
    const ruleRoots = ruleLayers.filter(l => l.parentId === null);
    if (ruleRoots.length !== 1) {
        return applications;
    }
    const ruleRoot = ruleRoots[0];
    const ruleChildren = ruleLayers.filter(l => l.parentId === ruleRoot.id);
    if (ruleChildren.length === 0) {
        return applications;
    }
    const conclusionLayer = ruleChildren.length === 1
        ? ruleChildren[0]
        : ruleChildren.find(c => !ruleLayers.some(l => l.parentId === c.id));
    if (!conclusionLayer) {
        return applications;
    }

    const filtered: RuleApplication[] = [];
    for (const app of applications) {
        try {
            const { clone, origToClone } = cloneDrawing(host);
            const remapped = new Map<Artefact, Artefact>();
            for (const [patternArt, hostArt] of app.matchedArtefacts) {
                remapped.set(patternArt, origToClone.get(hostArt) ?? hostArt);
            }
            const simulated: RuleApplication = {
                matchedArtefacts: remapped,
                hostArtefacts: new Set<Artefact>()
            };
            applyRuleConclusion(rule, clone, simulated, conclusionLayer);
            if (clone.checkLayerProvable(child.id).provable) {
                filtered.push(app);
            }
        } catch {
            // If goal-solvability cannot be determined for this application, keep it
            // so it is not incorrectly hidden.
            filtered.push(app);
        }
    }
    return filtered;
}

export interface MatchOptions {
    /**
     * When true (default), two different artefacts of the rule cannot be
     * matched to the same host artefact. When false, distinct pattern
     * artefacts may be matched to the very same host artefact.
     */
    injective?: boolean;
    /**
     * When true, the match is allowed to be bigger than the rule root layer:
     * dependencies of a candidate may be provably equal to (rather than
     * identical with) the already-matched images, and applications whose
     * images are provably equal are collapsed. Default false.
     */
    flexible?: boolean;
    /**
     * Host artefacts every returned application must involve, i.e. that must
     * be one of its matched images or a dependency of one. Object identity is
     * used, not provable equality. Default: no restriction.
     */
    mustInvolve?: readonly Artefact[];
}

function normalizeMatchOptions(options: MatchOptions = {}): Required<MatchOptions> {
    return {
        injective: options.injective ?? true,
        flexible: options.flexible ?? false,
        mustInvolve: options.mustInvolve ?? []
    };
}

export function findRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: MatchOptions = {},
    maxApplications = Infinity
): RuleApplication[] {
    validateRuleDrawing(rule);

    return findRootRuleApplications(rule, host, normalizeMatchOptions(options), maxApplications);
}

export function findFirstOrderRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: MatchOptions = {},
    maxApplications = Infinity
): RuleApplication[] {
    validateRuleDrawing(rule);

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length !== 1) {
        return [];
    }

    return findRootRuleApplications(rule, host, normalizeMatchOptions(options), maxApplications);
}

export function findSecondOrderRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: MatchOptions = {},
    maxApplications = Infinity
): RuleApplication[] {
    validateRuleDrawing(rule);

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length < 2) {
        return [];
    }

    return findRootRuleApplications(rule, host, normalizeMatchOptions(options), maxApplications);
}

function resolveHostRootId(
    ruleRoot: Layer,
    ruleArts: Artefact[],
    match: Map<Artefact, Artefact>,
    hostRoots: Layer[]
): string {
    const anchorLayerIds = new Set<string>();
    for (const a of ruleArts) {
        for (const dep of Object.values(a.dependencies)) {
            if (dep.layerId === ruleRoot.id && match.has(dep)) {
                anchorLayerIds.add(match.get(dep)!.layerId);
            }
        }
    }
    if (anchorLayerIds.size === 0) {
        return hostRoots[0].id;
    } else if (anchorLayerIds.size === 1) {
        return Array.from(anchorLayerIds)[0];
    } else {
        throw new Error("Consistency Check Failed: Matched artefacts span multiple root layers; cannot determine target layer.");
    }
}

export function applyRuleConclusion(rule: Drawing, host: Drawing, application: RuleApplication, childLayer: Layer): { artefacts: Artefact[]; created: Map<Artefact, Artefact> } {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];

    const childArts = rule.getArtefacts()
        .filter(a => a.layerId === childLayer.id && a.sortName !== "Equality");

    const match = application.matchedArtefacts;

    // Build label substitution map: rule root artefact label -> host artefact label
    const labelMap = new Map<string, string>();
    for (const [ruleArt, hostArt] of match) {
        const rl = typeof ruleArt.data.label === "string" ? ruleArt.data.label : "";
        const hl = typeof hostArt.data.label === "string" ? hostArt.data.label : "";
        if (rl) labelMap.set(rl, hl);
    }

    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const substituteLabel = (label: string): string => {
        if (labelMap.size === 0 || !label.includes("$")) return label;
        const sorted = [...labelMap.keys()].sort((a, b) => b.length - a.length);
        const pattern = sorted.map(k => `\\$${escapeRegExp(k)}`).join("|");
        return label.replace(new RegExp(pattern, "g"), m => labelMap.get(m.slice(1)) ?? m);
    };

    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);
    if (hostRoots.length === 0) {
        throw new Error("Consistency Check Failed: Host drawing has no root layer to add artefacts to.");
    }

    const hostRootId = resolveHostRootId(ruleRoot, childArts, match, hostRoots);

    const created = new Map<Artefact, Artefact>();
    const result: Artefact[] = [];

    processWhenReady(
        childArts,
        a => Object.values(a.dependencies).every(dep =>
            (dep.layerId === ruleRoot.id && match.has(dep)) ||
            (dep.layerId === childLayer.id && created.has(dep))
        ),
        a => {
            const newDeps: Record<string, Artefact> = {};
            for (const [key, dep] of Object.entries(a.dependencies)) {
                if (dep.layerId === ruleRoot.id) {
                    const img = match.get(dep);
                    if (!img) {
                        throw new Error(`Consistency Check Failed: No match found for rule artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    newDeps[key] = img;
                } else {
                    const copy = created.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for rule artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    newDeps[key] = copy;
                }
            }

            const copiedData = JSON.parse(JSON.stringify(a.data));
            if (typeof copiedData.label === "string") {
                copiedData.label = substituteLabel(copiedData.label);
            }
            // Equalities that justify the conclusion's sort equations may be
            // created later in this pass; validate once they are all in place.
            const newArt = host.newArtefact(a.sortName, newDeps, copiedData, hostRootId, false);
            created.set(a, newArt);
            result.push(newArt);
        },
        remaining => {
            const unresolved = remaining[0];
            const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
            throw new Error(`Consistency Check Failed: Cannot resolve dependencies when applying rule (artefact '${label}').`);
        }
    );

    // Re-create the rule's child-layer equalities in the host drawing (without validation)
    const childEqualities = rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && a.layerId === childLayer.id);

    for (const eq of childEqualities) {
        const resolvedChildren: Artefact[] = [];
        for (const child of artefactChildren(eq)) {
            if (child.layerId === ruleRoot.id) {
                const img = match.get(child);
                if (!img) {
                    throw new Error(`Consistency Check Failed: No match found for rule equality child '${child.data.label || child.sortName}'.`);
                }
                resolvedChildren.push(img);
            } else {
                const copy = created.get(child);
                if (!copy) {
                    throw new Error(`Consistency Check Failed: No copy created for rule equality child '${child.data.label || child.sortName}'.`);
                }
                resolvedChildren.push(copy);
            }
        }

        const uniqueChildren = Array.from(new Set(resolvedChildren));
        if (uniqueChildren.length >= 2) {
            const eqData = JSON.parse(JSON.stringify(eq.data));
            if (typeof eqData.label === "string") {
                eqData.label = substituteLabel(eqData.label);
            }
            const newEq = host.addEqualityArtefactUnchecked(uniqueChildren, hostRootId, eqData);
            created.set(eq, newEq);
            result.push(newEq);
        }
    }

    host.validateDrawingEquations();
    return { artefacts: result, created };
}

export function applyFirstOrderRule(rule: Drawing, host: Drawing, application: RuleApplication): { artefacts: Artefact[]; created: Map<Artefact, Artefact> } {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be applied.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a first-order rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a first-order rule requires the rule's root layer to have exactly one child layer.");
    }
    const childLayer = childLayers[0];

    return applyRuleConclusion(rule, host, application, childLayer);
}

export interface DerivedRule {
    name: string;
    drawing: Drawing;
    created?: Map<Artefact, Artefact>;
}

export interface SecondOrderRuleNames {
    hostName: string;
    ruleName: string;
}

export interface SecondOrderRuleApplicationResult {
    hostArtefacts: Artefact[];
    hostCreated: Map<Artefact, Artefact>;
    derivedRules: DerivedRule[];
}

export function applySecondOrderRule(rule: Drawing, host: Drawing, application: RuleApplication, names?: SecondOrderRuleNames): SecondOrderRuleApplicationResult {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be applied.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a second-order rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length < 2) {
        throw new Error("Consistency Check Failed: Applying a second-order rule requires the rule's root layer to have at least two child layers.");
    }

    // The conclusion is the unique child of the root layer that has no children of its own
    const conclusion = childLayers.find(child => {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        return childrenOfChild.length === 0;
    });
    if (!conclusion) {
        throw new Error("Consistency Check Failed: A second-order rule requires exactly one child layer of the root layer without children.");
    }

    // The premise layers are the other depth-2 child layers; each has at most one child layer (rule condition 4)
    const premiseLayers = childLayers.filter(child => child !== conclusion);

    // Step 1: apply the rule as if it were first-order, ignoring the other child layers of depth 2
    const { artefacts: hostArtefacts, created } = applyRuleConclusion(rule, host, application, conclusion);
    // The conclusion is merged into the host root; it must NOT be carried over
    // into the derived drawings created for each premise layer.
    const conclusionCreated = new Set<Artefact>(hostArtefacts);

    // Step 2: for each other child layer A with child layer B, create a new drawing
    const match = application.matchedArtefacts;
    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);
    if (hostRoots.length === 0) {
        throw new Error("Consistency Check Failed: Host drawing has no root layer to add artefacts to.");
    }

    const derivedRules: DerivedRule[] = [];

    for (const premise of premiseLayers) {
        const premiseArts = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName !== "Equality");

        const hostRootId = resolveHostRootId(ruleRoot, premiseArts, match, hostRoots);

        const derived = new Drawing(rule.sortStore);
        const derivedRootId = "root";

        // Copy the host root layer's artefacts into the derived drawing (standalone snapshot)
        const origToCopy = new Map<Artefact, Artefact>();
        const hostRootArts = host.getArtefacts()
            .filter(a => a.layerId === hostRootId && a.sortName !== "Equality" && !conclusionCreated.has(a));

        processWhenReady(
            hostRootArts,
            a => Object.values(a.dependencies).every(dep =>
                dep.layerId !== hostRootId || origToCopy.has(dep)
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const copy = origToCopy.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for host root artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    copiedDeps[key] = copy;
                }
                // Validate after all equalities of this drawing are instantiated.
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            () => {
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when copying host root artefacts for derived rule '${premise.name}'.`);
            }
        );

        const hostRootEqualities = host.getArtefacts()
            .filter(a => a.layerId === hostRootId && a.sortName === "Equality" && !conclusionCreated.has(a));
        for (const eq of hostRootEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        // Instantiate the premise layer A's artefacts in the derived root layer
        const aCreated = new Map<Artefact, Artefact>();
        processWhenReady(
            premiseArts,
            a => Object.values(a.dependencies).every(dep =>
                (dep.layerId === ruleRoot.id && match.has(dep) && origToCopy.has(match.get(dep)!)) ||
                (dep.layerId === premise.id && aCreated.has(dep))
            ),
            a => {
                const newDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (dep.layerId === ruleRoot.id) {
                        const img = match.get(dep);
                        const copy = img ? origToCopy.get(img) : undefined;
                        if (!img || !copy) {
                            throw new Error(`Consistency Check Failed: No copy found for matched rule artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    } else {
                        const copy = aCreated.get(dep);
                        if (!copy) {
                            throw new Error(`Consistency Check Failed: No copy created for premise artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    }
                }
                const newArt = derived.newArtefact(a.sortName, newDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                aCreated.set(a, newArt);
            },
            remaining => {
                const unresolved = remaining[0];
                const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when instantiating premise layer '${premise.name}' (artefact '${label}').`);
            }
        );

        const premiseEqualities = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName === "Equality");
        for (const eq of premiseEqualities) {
            const resolvedChildren: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                if (child.layerId === ruleRoot.id) {
                    const img = match.get(child);
                    const copy = img ? origToCopy.get(img) : undefined;
                    if (!img || !copy) {
                        throw new Error(`Consistency Check Failed: No copy found for matched rule equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                } else {
                    const copy = aCreated.get(child);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for premise equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                }
            }
            const uniqueChildren = Array.from(new Set(resolvedChildren));
            if (uniqueChildren.length >= 2) {
                const newEq = derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
                aCreated.set(eq, newEq);
            }
        }

        // The child layer B of the premise layer A (at most one, by rule condition 4)
        const childOfPremise = rule.getAllLayers().filter(l => l.parentId === premise.id)[0];
        if (!childOfPremise) {
            throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' has no child layer.`);
        }

        derived.addLayer(childOfPremise.id, "Goal", derivedRootId, childOfPremise.color, childOfPremise.colorEnabled);

        // Copy the child layer B's artefacts, adapted to this parent
        const bArts = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName !== "Equality");
        const bCreated = new Map<Artefact, Artefact>();
        processWhenReady(
            bArts,
            a => Object.values(a.dependencies).every(dep =>
                (dep.layerId === ruleRoot.id && match.has(dep) && origToCopy.has(match.get(dep)!)) ||
                (dep.layerId === premise.id && aCreated.has(dep)) ||
                (dep.layerId === childOfPremise.id && bCreated.has(dep))
            ),
            a => {
                const newDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (dep.layerId === ruleRoot.id) {
                        const img = match.get(dep);
                        const copy = img ? origToCopy.get(img) : undefined;
                        if (!img || !copy) {
                            throw new Error(`Consistency Check Failed: No copy found for matched rule artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    } else if (dep.layerId === premise.id) {
                        const copy = aCreated.get(dep);
                        if (!copy) {
                            throw new Error(`Consistency Check Failed: No copy created for premise artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    } else {
                        const copy = bCreated.get(dep);
                        if (!copy) {
                            throw new Error(`Consistency Check Failed: No copy created for child layer artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    }
                }
                const newArt = derived.newArtefact(a.sortName, newDeps, JSON.parse(JSON.stringify(a.data)), childOfPremise.id, false);
                bCreated.set(a, newArt);
            },
            remaining => {
                const unresolved = remaining[0];
                const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when copying child layer '${childOfPremise.name}' (artefact '${label}').`);
            }
        );

        const childEqualities = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName === "Equality");
        for (const eq of childEqualities) {
            const resolvedChildren: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                if (child.layerId === ruleRoot.id) {
                    const img = match.get(child);
                    const copy = img ? origToCopy.get(img) : undefined;
                    if (!img || !copy) {
                        throw new Error(`Consistency Check Failed: No copy found for matched rule equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                } else if (child.layerId === premise.id) {
                    const copy = aCreated.get(child);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for premise equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                } else {
                    const copy = bCreated.get(child);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for child layer equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                }
            }
            const uniqueChildren = Array.from(new Set(resolvedChildren));
            if (uniqueChildren.length >= 2) {
                const newEq = derived.addEqualityArtefactUnchecked(uniqueChildren, childOfPremise.id, JSON.parse(JSON.stringify(eq.data)));
                bCreated.set(eq, newEq);
            }
        }

        // Every equality is in place; check the sort equations of the whole
        // derived drawing, including artefacts created before their justifying
        // equalities above.
        derived.validateDrawingEquations();

        const derivedName = names
            ? `${names.hostName} > ${names.ruleName} > ${premise.name}`
            : premise.name;
        const derivedCreated = new Map<Artefact, Artefact>([...aCreated, ...bCreated]);
        derivedRules.push({ name: derivedName, drawing: derived, created: derivedCreated });
    }

    return { hostArtefacts, hostCreated: created, derivedRules };
}

export interface ReverseRule {
    premiseName: string;
    drawing: Drawing;
}

/**
 * Display/export name of a rule applied through a premise's reverse rule,
 * generated on demand for a reversible second-order rule (see
 * `generateFirstOrderReverseRules`). Shared by the UI (virtual rule-application
 * entries), Rocq export (the synthesized admitted axiom per premise) and
 * proof-trace replay (reconstructing the same virtual name), so it must stay
 * deterministic given only the base rule's saved name and premise name.
 */
export function reverseRuleEntryName(ruleName: string, premiseName: string): string {
    return `${ruleName} > ${premiseName} (reverse)`;
}

/**
 * Names of the premise layers a reversible second-order rule would generate a
 * reverse rule for, read directly off the layer structure. Cheap: unlike
 * `generateFirstOrderReverseRules`, it never copies artefacts, so it is safe
 * to call on every keystroke of the rule-name filter.
 */
export function reversiblePremiseLayerNames(rule: Drawing): string[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    const conclusion = childLayers.find(child => layers.filter(l => l.parentId === child.id).length === 0);
    if (!conclusion) {
        return [];
    }
    return childLayers.filter(child => child !== conclusion).map(child => child.name);
}

export function generateFirstOrderReverseRules(rule: Drawing): ReverseRule[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Generating reverse rules requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length < 2) {
        throw new Error("Consistency Check Failed: Generating reverse rules requires the rule to be second-order (at least two child layers of root).");
    }

    const conclusion = childLayers.find(child => {
        return layers.filter(l => l.parentId === child.id).length === 0;
    });
    if (!conclusion) {
        throw new Error("Consistency Check Failed: Second-order rule must have exactly one child layer of the root without children.");
    }

    const premiseLayers = childLayers.filter(child => child !== conclusion);
    const results: ReverseRule[] = [];

    for (const premise of premiseLayers) {
        const childOfPremise = layers.filter(l => l.parentId === premise.id)[0];
        if (!childOfPremise) {
            throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' has no child layer.`);
        }

        const derived = new Drawing(rule.sortStore);
        const derivedRootId = "root";
        const origToCopy = new Map<Artefact, Artefact>();

        const rootArts = rule.getArtefacts()
            .filter(a => a.layerId === ruleRoot.id && a.sortName !== "Equality");
        processWhenReady(
            rootArts,
            a => Object.values(a.dependencies).every(dep =>
                dep.layerId === ruleRoot.id && origToCopy.has(dep)
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                // Equalities are added after the artefacts; validate at the end.
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve root artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const rootEqualities = rule.getArtefacts()
            .filter(a => a.layerId === ruleRoot.id && a.sortName === "Equality");
        for (const eq of rootEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        const conclusionArts = rule.getArtefacts()
            .filter(a => a.layerId === conclusion.id && a.sortName !== "Equality");
        processWhenReady(
            conclusionArts,
            a => Object.values(a.dependencies).every(dep =>
                ((dep.layerId === ruleRoot.id || dep.layerId === conclusion.id) && origToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve conclusion artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const conclusionEqualities = rule.getArtefacts()
            .filter(a => a.layerId === conclusion.id && a.sortName === "Equality");
        for (const eq of conclusionEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        const premiseArts = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName !== "Equality");
        processWhenReady(
            premiseArts,
            a => Object.values(a.dependencies).every(dep =>
                ((dep.layerId === ruleRoot.id || dep.layerId === premise.id) && origToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve premise artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const premiseEqualities = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName === "Equality");
        for (const eq of premiseEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        derived.addLayer(childOfPremise.id, childOfPremise.name, derivedRootId, childOfPremise.color, childOfPremise.colorEnabled);

        const goalArts = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName !== "Equality");
        const goalToCopy = new Map<Artefact, Artefact>();
        processWhenReady(
            goalArts,
            a => Object.values(a.dependencies).every(dep =>
                (origToCopy.has(dep)) ||
                (dep.layerId === childOfPremise.id && goalToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (origToCopy.has(dep)) {
                        copiedDeps[key] = origToCopy.get(dep)!;
                    } else {
                        copiedDeps[key] = goalToCopy.get(dep)!;
                    }
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), childOfPremise.id, false);
                goalToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve goal artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const goalEqualities = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName === "Equality");
        for (const eq of goalEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => {
                    if (origToCopy.has(c)) return origToCopy.get(c);
                    if (goalToCopy.has(c)) return goalToCopy.get(c);
                    return undefined;
                })
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, childOfPremise.id, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        // All artefacts and equalities are now present: verify sort equations
        // that depend on equalities created after their artefacts.
        derived.validateDrawingEquations();
        derived.setIsRule(true);
        results.push({ premiseName: premise.name, drawing: derived });
    }

    return results;
}
