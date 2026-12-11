import type { Drawing } from '../drawing.svelte.ts';
import {
    type Artefact,
    artefactChildren,
    buildEqualityAdjacency,
    isEqualityConnected,
    tryResolveDependencyPath
} from '../artefact.svelte.ts';
import { sortRankMap } from '../sorts';

/**
 * Backtracking match of a layer against its parent layer, up to provable
 * equality. Extracted from `Drawing.checkLayerProvable`; the drawing supplies
 * the layers, artefacts and sort store through its public API.
 */
export function checkLayerProvable(
    drawing: Drawing,
    layerId: string
): { provable: boolean; reason?: string; match?: Map<Artefact, Artefact> } {
    const layer = drawing.getLayer(layerId);
    if (!layer) {
        throw new Error(`Consistency Check Failed: Layer '${layerId}' does not exist.`);
    }
    if (layer.parentId === null) {
        return { provable: false, reason: `Layer '${layer.name}' has no parent layer.` };
    }

    const parentId: string = layer.parentId;
    const parentLayer = drawing.getLayer(parentId);
    const parentName = parentLayer ? parentLayer.name : parentId;

    const allArtefacts = drawing.getArtefacts();
    const layerArtefacts = allArtefacts.filter(a => a.layerId === layerId);
    const parentArtefacts = allArtefacts.filter(b => b.layerId === parentId);

    const pattern: Artefact[] = [];
    const equalityConstraints: Array<{ children: Artefact[] }> = [];

    for (const art of layerArtefacts) {
        if (art.sortName === "Equality") {
            const children = artefactChildren(art);

            if (children.length < 2) {
                return {
                    provable: false,
                    reason: `Degenerate equality artefact (fewer than 2 children) in layer '${layer.name}'.`
                };
            }

            equalityConstraints.push({ children });
        } else {
            pattern.push(art);
        }
    }

    const patternSet = new Set<Artefact>(pattern);
    const sortRank = sortRankMap(drawing.sortStore);
    const assignment = new Map<Artefact, Artefact>();

    // Every equality check below happens at the same layer. Build the
    // adjacency graph once instead of rebuilding it inside areEqual() for
    // every candidate and every dependency.
    const equalityAdjacency = buildEqualityAdjacency(drawing, parentId);
    const areEqual = (a: Artefact, b: Artefact): boolean => isEqualityConnected(equalityAdjacency, a, b);
    const matchesExpected = (candidate: Artefact, expected: Artefact): boolean =>
        candidate === expected || areEqual(candidate, expected);

    const candidatesBySort = new Map<string, Artefact[]>();
    for (const cand of parentArtefacts) {
        let list = candidatesBySort.get(cand.sortName);
        if (!list) {
            list = [];
            candidatesBySort.set(cand.sortName, list);
        }
        list.push(cand);
    }
    const candidatesOf = (a: Artefact): Artefact[] => candidatesBySort.get(a.sortName) ?? [];

    interface EquationEndpoint { pattern: Artefact; path: string[] }
    interface EquationCheck { endpoints: EquationEndpoint[] | null }
    const equationChecks = new Map<Artefact, EquationCheck[]>();
    for (const a of pattern) {
        const def = drawing.sortStore.getSort(a.sortName);
        if (!def || def.equations.length === 0) continue;

        const checks: EquationCheck[] = def.equations.map(equation => {
            const endpoints: EquationEndpoint[] = [];
            for (const path of equation.paths) {
                const endpoint = tryResolveDependencyPath(a, path);
                if (!endpoint) return { endpoints: null };
                endpoints.push({ pattern: endpoint, path });
            }
            return { endpoints };
        });
        equationChecks.set(a, checks);
    }

    const checkSortEquations = (
        a: Artefact,
        cand: Artefact,
        images: Map<Artefact, Artefact>,
        partial: boolean
    ): boolean => {
        for (const check of equationChecks.get(a) ?? []) {
            if (!check.endpoints) return false;
            const hosts = check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));
            if (hosts.some(host => host === undefined)) return false;

            const values = check.endpoints.map(endpoint =>
                patternSet.has(endpoint.pattern) ? images.get(endpoint.pattern) : endpoint.pattern
            );
            // A pattern endpoint may be assigned after the artefact whose
            // equation mentions it; its image is checked when that endpoint
            // is assigned and again at the leaf.
            if (values.some(value => value === undefined)) {
                if (!partial) return false;
                continue;
            }

            const firstHost = hosts[0]!;
            const firstValue = values[0]!;
            if (!areEqual(firstHost, firstValue)) return false;
            for (let i = 1; i < hosts.length; i++) {
                if (!areEqual(firstHost, hosts[i]!) || !areEqual(firstValue, values[i]!)) {
                    return false;
                }
            }
        }
        return true;
    };

    // When a dependent artefact is assigned before one of the artefacts it
    // refers to, remember where that reference's image must land.
    interface ForwardConstraint { expected: Artefact }
    const constraints = new Map<Artefact, ForwardConstraint[]>();

    const candidateIsAllowed = (a: Artefact, cand: Artefact): boolean => {
        for (const constraint of constraints.get(a) ?? []) {
            if (!matchesExpected(cand, constraint.expected)) return false;
        }
        for (const [key, dep] of Object.entries(a.dependencies)) {
            const hostDep = cand.dependencies[key];
            if (hostDep === undefined) return false;
            if (patternSet.has(dep)) {
                const image = assignment.get(dep);
                if (image !== undefined && !matchesExpected(hostDep, image)) return false;
            } else if (!matchesExpected(hostDep, dep)) {
                return false;
            }
        }
        return checkSortEquations(a, cand, assignment, true);
    };

    const feasibleChoices = (a: Artefact): Artefact[] => {
        const choices: Artefact[] = [];
        for (const cand of candidatesOf(a)) {
            if (candidateIsAllowed(a, cand)) choices.push(cand);
        }
        return choices;
    };

    const checkEqualityConstraints = (): boolean => {
        for (const c of equalityConstraints) {
            const imgs: Artefact[] = [];
            for (const child of c.children) {
                const img = patternSet.has(child) ? assignment.get(child) : child;
                if (!img) return false;
                imgs.push(img);
            }
            for (let i = 1; i < imgs.length; i++) {
                if (!areEqual(imgs[0], imgs[i])) return false;
            }
        }
        for (const [a, cand] of assignment) {
            if (!checkSortEquations(a, cand, assignment, false)) return false;
        }
        return true;
    };

    const backtrack = (): boolean => {
        // Most-constrained-first: assigning scarce, highly constraining
        // artefacts early prunes whole branches at once.
        let next: Artefact | null = null;
        let nextChoices: Artefact[] = [];
        let bestSize = Infinity;
        let bestScore = -Infinity;
        for (const a of pattern) {
            if (assignment.has(a)) continue;
            const choices = feasibleChoices(a);
            if (choices.length === 0) return false;
            let depCount = 0;
            for (const dep of Object.values(a.dependencies)) {
                if (patternSet.has(dep)) depCount++;
            }
            const score = depCount * 100000 + (sortRank.get(a.sortName) ?? -1);
            if (choices.length < bestSize || (choices.length === bestSize && score > bestScore)) {
                bestSize = choices.length;
                bestScore = score;
                next = a;
                nextChoices = choices;
            }
        }

        if (!next) return checkEqualityConstraints();

        const a = next;
        for (const cand of nextChoices) {
            const added: Array<{ dep: Artefact; constraint: ForwardConstraint }> = [];
            for (const [key, dep] of Object.entries(a.dependencies)) {
                if (!patternSet.has(dep) || assignment.has(dep)) continue;
                const hostDep = cand.dependencies[key];
                if (!hostDep) continue;
                const constraint: ForwardConstraint = { expected: hostDep };
                const list = constraints.get(dep) ?? [];
                list.push(constraint);
                constraints.set(dep, list);
                added.push({ dep, constraint });
            }
            for (const check of equationChecks.get(a) ?? []) {
                if (!check.endpoints) continue;
                const hosts = check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));
                check.endpoints.forEach((endpoint, index) => {
                    if (!patternSet.has(endpoint.pattern) || assignment.has(endpoint.pattern)) return;
                    const host = hosts[index];
                    if (!host) return;
                    const constraint: ForwardConstraint = { expected: host };
                    const list = constraints.get(endpoint.pattern) ?? [];
                    list.push(constraint);
                    constraints.set(endpoint.pattern, list);
                    added.push({ dep: endpoint.pattern, constraint });
                });
            }

            assignment.set(a, cand);
            if (backtrack()) return true;
            assignment.delete(a);
            for (const { dep, constraint } of added) {
                const list = constraints.get(dep)!;
                const index = list.indexOf(constraint);
                if (index >= 0) list.splice(index, 1);
            }
        }
        return false;
    };

    if (backtrack()) {
        return { provable: true, match: new Map(assignment) };
    }

    return {
        provable: false,
        reason: `Layer '${layer.name}' has no match in parent layer '${parentName}' compatible with its dependencies up to provable equality.`
    };
}
