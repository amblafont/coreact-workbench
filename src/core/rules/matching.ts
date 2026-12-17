import { sortRankMap } from '../sorts';
import type { SortStore } from '../sorts';
import {
    artefactChildren, buildEqualityAdjacency, isEqualityConnected, tryResolveDependencyPath
} from '../artefact.svelte.ts';
import type { Artefact } from '../artefact.svelte.ts';
import { isChainPath, enumerateChainPaths, flattenChainPath, type ChainPath } from '../chainPaths';
import { Drawing } from '../drawing.svelte.ts';
import { applicationsEquivalent } from './shared';
import type { RuleApplication, MatchOptions } from './types';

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
    const candidatesOf = (a: Artefact): Artefact[] => {
        const def = sortStore.getSort(a.sortName);
        if (def?.chain) {
            return hostCandidates.filter(c => c.sortName === def.chain!.contentSortName || c.sortName === def.name);
        }
        return candidatesBySort.get(a.sortName) ?? [];
    };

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
        if (isChainPath(cand)) {
            for (const el of cand.elements) add(el);
        }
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

    const chainPathsEqual = (p1: ChainPath, p2: ChainPath): boolean => {
        if (p1.elements.length !== p2.elements.length) return false;
        for (let i = 0; i < p1.elements.length; i++) {
            if (flexible) {
                if (!hostAreEqual(p1.elements[i], p2.elements[i], p1.elements[i].layerId)) return false;
            } else if (p1.elements[i] !== p2.elements[i]) {
                return false;
            }
        }
        return true;
    };

    const matchesHost = (cand: Artefact, required: Artefact, layerId: string): boolean => {
        if (cand === required) return true;
        if (isChainPath(cand) && isChainPath(required)) {
            return chainPathsEqual(cand, required);
        }
        return flexible && hostAreEqual(cand, required, layerId);
    };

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
        if (injective) {
            if (used.has(cand)) return false;
            if (isChainPath(cand) && cand.elements.some(el => used.has(el))) return false;
        }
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
        const sortDef = sortStore.getSort(a.sortName);
        let cands: Artefact[];
        if (sortDef?.chain) {
            const leftDep = a.dependencies.left;
            const rightDep = a.dependencies.right;
            const leftImg = assignment.get(leftDep);
            const rightImg = assignment.get(rightDep);
            if (!leftImg || !rightImg) return [];
            cands = enumerateChainPaths(
                hostCandidates,
                sortDef.chain,
                leftImg,
                rightImg,
                (actual, expected) => matchesHost(actual, expected, actual.layerId),
                (x, y) => hostAreEqual(x, y, x.layerId),
                cand => !injective || !used.has(cand)
            );
        } else {
            cands = candidatesOf(a);
        }
        for (const cand of cands) {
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
            const sortDef = sortStore.getSort(a.sortName);
            if (sortDef?.chain) {
                const leftDep = a.dependencies.left;
                const rightDep = a.dependencies.right;
                const leftAssigned = !patternSet.has(leftDep) || assignment.has(leftDep);
                const rightAssigned = !patternSet.has(rightDep) || assignment.has(rightDep);
                if (!leftAssigned || !rightAssigned) {
                    continue;
                }
            }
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
            const unassigned = patternArts.filter(a => !assignment.has(a));
            if (unassigned.length > 0) {
                const a = unassigned[0];
                const choices = feasibleChoices(a);
                if (choices.length === 0) return;
                next = a;
                nextChoices = choices;
            }
        }

        if (!next) {
            if (checkEqualityConstraints()) {
                const hostArtefacts = new Set<Artefact>();
                const addHostArtefact = (art: Artefact): void => {
                    if (isChainPath(art)) {
                        for (const nested of art.getSelfAndDependencies()) hostArtefacts.add(nested);
                    } else {
                        hostArtefacts.add(art);
                    }
                };
                const matchedChains = new Map<Artefact, ChainPath>();
                for (const cand of assignment.values()) {
                    addHostArtefact(cand);
                }
                for (const [a, cand] of assignment) {
                    if (isChainPath(cand)) {
                        matchedChains.set(a, cand);
                    }
                    for (const [k] of Object.entries(a.dependencies)) {
                        const hostDep = cand.dependencies[k];
                        if (hostDep !== undefined) {
                            addHostArtefact(hostDep);
                        }
                    }
                }
                const app: RuleApplication = {
                    matchedArtefacts: new Map(assignment),
                    hostArtefacts,
                    ...(matchedChains.size > 0 ? { matchedChains } : {})
                };
                if (addUniqueResult(app)) {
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
            if (isChainPath(cand)) {
                for (const el of cand.elements) used.add(el);
            }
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
            if (isChainPath(cand)) {
                for (const el of cand.elements) used.delete(el);
            }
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
