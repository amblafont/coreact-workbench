import type { Drawing } from '../drawing.svelte.ts';
import {
    type Artefact,
    buildEqualityAdjacencyFor,
    isEqualityConnected,
    resolveDependencyPath
} from '../artefact.svelte.ts';
import { isChainPath } from '../chainPaths';

/**
 * Check an artefact's sort equations against the given artefact list.
 * All paths in one equation denote artefacts that must be provably equal.
 */
export function validateSortEquations(
    drawing: Drawing,
    art: Artefact,
    artefacts: readonly Artefact[] = drawing.getArtefacts(),
    layerId: string = art.layerId
): void {
    const def = drawing.sortStore.getSort(art.sortName);
    if (!def || def.equations.length === 0) return;
    const adj = buildEqualityAdjacencyFor(artefacts, drawing.getAncestors(layerId));
    for (const eq of def.equations) {
        const endpoints = eq.paths.map(path => resolveDependencyPath(art, path));
        const first = endpoints[0];
        for (let i = 1; i < endpoints.length; i++) {
            if (!isEqualityConnected(adj, first, endpoints[i])) {
                throw new Error(
                    `Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (sort '${art.sortName}') violates equation '${eq.raw}': ` +
                    `'${first.data.label || first.sortName}' and '${endpoints[i].data.label || endpoints[i].sortName}' are not provably equal.`
                );
            }
        }
    }
}

/** Check every artefact in a drawing against its sort equations. */
export function validateDrawingEquations(
    drawing: Drawing,
    artefacts: readonly Artefact[] = drawing.getArtefacts()
): void {
    const adjByLayer = new Map<string, Map<Artefact, Set<Artefact>>>();
    for (const art of artefacts) {
        const def = drawing.sortStore.getSort(art.sortName);
        if (!def || def.equations.length === 0) continue;
        let adj = adjByLayer.get(art.layerId);
        if (!adj) {
            adj = buildEqualityAdjacencyFor(artefacts, drawing.getAncestors(art.layerId));
            adjByLayer.set(art.layerId, adj);
        }
        for (const eq of def.equations) {
            const endpoints = eq.paths.map(path => resolveDependencyPath(art, path));
            const first = endpoints[0];
            for (let i = 1; i < endpoints.length; i++) {
                if (!isEqualityConnected(adj, first, endpoints[i])) {
                    throw new Error(
                        `Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (sort '${art.sortName}') violates equation '${eq.raw}': ` +
                        `'${first.data.label || first.sortName}' and '${endpoints[i].data.label || endpoints[i].sortName}' are not provably equal.`
                    );
                }
            }
        }
    }
}

export function validateEqualityDependencies(drawing: Drawing, artefacts: Artefact[], layerId: string): void {
    const uniqueArtefacts = Array.from(new Set(artefacts));
    if (uniqueArtefacts.length < 2) {
        throw new Error("Consistency Check Failed: An equality artefact must connect at least two distinct artefacts.");
    }

    const allowedAncestors = drawing.getAncestors(layerId);

    // 1. Validate sort uniformity & layer hierarchy
    const firstSort = uniqueArtefacts[0].sortName;
    for (const art of uniqueArtefacts) {
        const sDef = drawing.sortStore.getSort(art.sortName);
        if (sDef?.chain || isChainPath(art)) {
            throw new Error(`Consistency Check Failed: Equalities involving chain artefacts or chain paths of sort '${art.sortName}' are disallowed.`);
        }
        if (art.sortName !== firstSort) {
            throw new Error(`Consistency Check Failed: All artefacts in an equality artefact must be of the same sort. Found '${firstSort}' and '${art.sortName}'.`);
        }
        if (!allowedAncestors.has(art.layerId)) {
            const artLayerName = drawing.getLayer(art.layerId)?.name || art.layerId;
            const targetLayerName = drawing.getLayer(layerId)?.name || layerId;
            throw new Error(`Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (in layer '${artLayerName}') is not in layer '${targetLayerName}' or any of its lower ancestor layers.`);
        }
    }

    // 2. Pairwise dependency check against first artefact
    const sortDef = drawing.sortStore.getSort(firstSort);
    if (!sortDef) {
        throw new Error(`Consistency Check Failed: Sort '${firstSort}' is not defined.`);
    }

    const firstArt = uniqueArtefacts[0];
    for (let i = 1; i < uniqueArtefacts.length; i++) {
        const otherArt = uniqueArtefacts[i];

        for (const [depKey] of Object.entries(sortDef.dependencies)) {
            const firstDep = firstArt.dependencies[depKey];
            const otherDep = otherArt.dependencies[depKey];

            if (!firstDep || !otherDep) {
                throw new Error(`Consistency Check Failed: Missing artefact dependency '${depKey}' for equality check.`);
            }
            if (!drawing.areEqual(firstDep, otherDep, layerId)) {
                throw new Error(`Consistency Check Failed: Dependencies '${depKey}' of artefacts '${firstArt.data.label || firstArt.sortName}' and '${otherArt.data.label || otherArt.sortName}' are not equal at layer '${layerId}'.`);
            }
        }
    }
}
