import type { Drawing } from '../drawing.svelte.ts';
import {
    type Artefact,
    buildEqualityAdjacencyFor,
    isEqualityConnected,
    resolveDependencyPath,
    tryResolveDependencyPath
} from '../artefact.svelte.ts';
import { isChainPath, pathElementEndpoints } from '../chainPaths';
import type { ChainSortMetadata, SortDefinition } from '../sorts';

function artefactLabel(art: Artefact): string {
    const lbl = (art.data as any)?.label;
    return typeof lbl === 'string' && lbl ? lbl : art.sortName;
}

/** Resolve a sort-equation endpoint path rooted at a draft's picked dependencies. */
export function tryResolveDraftDependencyPath(
    pickedDeps: Readonly<Record<string, Artefact>>,
    path: readonly string[]
): Artefact | undefined {
    const [first, ...rest] = path;
    if (!first) return undefined;
    const root = pickedDeps[first];
    if (!root) return undefined;
    if (rest.length === 0) return root;
    return tryResolveDependencyPath(root, rest);
}

/** Equality adjacency over all equality artefacts in the drawing (all layers). */
export function buildGlobalEqualityAdjacency(drawing: Drawing): Map<Artefact, Set<Artefact>> {
    const artefacts = drawing.getArtefacts();
    const allLayers = new Set<string>();
    for (const layer of drawing.getAllLayers()) allLayers.add(layer.id);
    for (const art of artefacts) allLayers.add(art.layerId);
    // No layer restriction for draft picking: allow equalities from any layer.
    return buildEqualityAdjacencyFor(artefacts, allLayers);
}

export interface DraftDependencyCompatibilityOptions {
    /** Precomputed global equality adjacency (all layers). */
    adjacency?: Map<Artefact, Set<Artefact>>;
}

/**
 * Check sort equations for a hypothetical draft dependency assignment.
 * Returns violation messages; empty means compatible.
 *
 * Uses global (all-layer) equality proofs because the draft layer is not final.
 * Partial closure only: unresolved endpoints are skipped.
 */
export function getDraftDependencyEquationViolations(
    drawing: Drawing,
    sortDefOrName: SortDefinition | string,
    pickedDeps: Readonly<Record<string, Artefact>>,
    depKey: string,
    candidate: Artefact,
    options: DraftDependencyCompatibilityOptions = {}
): string[] {
    const def = typeof sortDefOrName === 'string'
        ? drawing.sortStore.getSort(sortDefOrName)
        : sortDefOrName;
    if (!def || def.equations.length === 0) return [];

    const hypothetical: Readonly<Record<string, Artefact>> = { ...pickedDeps, [depKey]: candidate };
    const adj = options.adjacency ?? buildGlobalEqualityAdjacency(drawing);
    const violations: string[] = [];

    for (const eq of def.equations) {
        const resolved = eq.paths
            .map(path => ({ path, art: tryResolveDraftDependencyPath(hypothetical, path) }))
            .filter((entry): entry is { path: string[]; art: Artefact } => entry.art !== undefined);
        if (resolved.length < 2) continue;
        const first = resolved[0];
        for (let i = 1; i < resolved.length; i++) {
            const other = resolved[i];
            if (!isEqualityConnected(adj, first.art, other.art)) {
                const firstPath = first.path.join('.');
                const otherPath = other.path.join('.');
                violations.push(
                    `Dependency '${depKey}' = '${artefactLabel(candidate)}' is incompatible with sort equation '${eq.raw}': ` +
                    `'${firstPath}' (${artefactLabel(first.art)}) is not provably equal to '${otherPath}' (${artefactLabel(other.art)}).`
                );
            }
        }
    }
    return violations;
}

export function isDraftDependencyCompatible(
    drawing: Drawing,
    sortDefOrName: SortDefinition | string,
    pickedDeps: Readonly<Record<string, Artefact>>,
    depKey: string,
    candidate: Artefact,
    options: DraftDependencyCompatibilityOptions = {}
): boolean {
    return getDraftDependencyEquationViolations(drawing, sortDefOrName, pickedDeps, depKey, candidate, options).length === 0;
}

export interface PathPickCheckOptions {
    /** Precomputed global equality adjacency (all layers). */
    adjacency?: Map<Artefact, Set<Artefact>>;
}

/** Equality predicate for endpoint contiguity using global (all-layer) proofs. */
export function globalEqualityPredicate(
    adjacency: Map<Artefact, Set<Artefact>>
): (a: Artefact, b: Artefact) => boolean {
    return (a, b) => isEqualityConnected(adjacency, a, b);
}

/**
 * Whether `candidate` can extend an in-progress chain path pick.
 *
 * Only content/chain elements of the sort are accepted. Once an element has
 * been picked, the candidate's left endpoint must be provably equal to the
 * previous element's right endpoint. Equality proofs come from all layers:
 * the draft layer is not final and may change while picking.
 */
export function isPathPickCandidateCompatible(
    drawing: Drawing,
    meta: ChainSortMetadata,
    accumulated: readonly Artefact[],
    candidate: Artefact,
    options: PathPickCheckOptions = {}
): boolean {
    if (candidate.sortName !== meta.contentSortName && candidate.sortName !== meta.chainSortName) {
        return false;
    }
    if (accumulated.length === 0) return true;
    try {
        const previousRight = pathElementEndpoints(accumulated[accumulated.length - 1], meta).right;
        const candidateLeft = pathElementEndpoints(candidate, meta).left;
        const adjacency = options.adjacency ?? buildGlobalEqualityAdjacency(drawing);
        return isEqualityConnected(adjacency, previousRight, candidateLeft);
    } catch {
        return false;
    }
}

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
