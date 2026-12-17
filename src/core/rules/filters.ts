import { sortRankMap } from '../sorts';
import { EqualityArtefact, artefactChildren, buildEqualityAdjacency, isEqualityConnected } from '../artefact.svelte.ts';
import type { Artefact, Layer } from '../artefact.svelte.ts';
import { isChainPath } from '../chainPaths';
import { Drawing } from '../drawing.svelte.ts';
import { orderPatternBySort, hostRootLayerIdOf, cloneDrawing, resolveMatchedDependency, resolveHostRootId } from './shared';
import { applyRuleConclusion } from './apply';
import type { RuleApplication } from './types';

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
                    const img = resolveMatchedDependency(a, d => app.matchedArtefacts.get(d));
                    if (!img) return null;
                    if (isChainPath(img)) {
                        return `chain:[${img.elements.map(el => getHostKey(el)).join(",")}]`;
                    }
                    return getHostKey(img);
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
    const depsMatch = (candDep: Artefact, expected: Artefact): boolean => {
        if (candDep === expected) return true;
        if (isChainPath(candDep) && isChainPath(expected)) {
            if (candDep.elements.length !== expected.elements.length) return false;
            for (let i = 0; i < candDep.elements.length; i++) {
                const a = candDep.elements[i];
                const b = expected.elements[i];
                if (a !== b && !hostAreEqual(a, b, a.layerId)) return false;
            }
            return true;
        }
        return hostAreEqual(candDep, expected, candDep.layerId);
    };

    const conclusionAlreadyHolds = (): boolean => {
        for (const eq of conclusionEqualities) {
            const resolved: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                let img: Artefact | undefined;
                if (patternSet.has(child)) {
                    img = assignment.get(child);
                } else if (child.layerId === ruleRoot.id) {
                    img = resolveMatchedDependency(child, d => app.matchedArtefacts.get(d));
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
                    expected = resolveMatchedDependency(dep, d => app.matchedArtefacts.get(d));
                } else {
                    ok = false;
                    break;
                }
                if (!expected) {
                    ok = false;
                    break;
                }
                if (!depsMatch(candDep, expected)) {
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
