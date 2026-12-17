import { Artefact } from './artefact.svelte.ts';
import type { ChainSortMetadata } from './sorts';

/**
 * A concrete path stored in a chain-typed dependency slot.
 *
 * `ChainPath` is artefact-shaped (it is an `Artefact` with the chain sort, the
 * default `"..."` label and derived `left`/`right` endpoints) so existing
 * rendering, layer and dependency consumers can treat it uniformly. It is
 * deliberately never added to a drawing's artefact list and never serialized
 * as an artefact: only its elements are persisted.
 */
export class ChainPath extends Artefact {
    public readonly elements: Artefact[];
    public readonly chainMeta: ChainSortMetadata;

    constructor(
        id: string,
        elements: Artefact[],
        chainMeta: ChainSortMetadata,
        layerId?: string,
        visible = true
    ) {
        const { left, right } = chainEndpoints(elements, chainMeta);
        super(
            id,
            chainMeta.chainSortName,
            { left, right },
            { label: '...' },
            () => null,
            layerId ?? left.layerId,
            visible
        );
        this.elements = [...elements];
        this.chainMeta = chainMeta;
    }

    /** A path depends on its endpoints and on every artefact along the path. */
    override getSelfAndDependencies(): Set<Artefact> {
        const result = new Set<Artefact>();
        result.add(this);
        for (const element of this.elements) {
            for (const nested of element.getSelfAndDependencies()) result.add(nested);
        }
        for (const endpoint of Object.values(this.dependencies)) {
            if (endpoint instanceof Artefact) {
                for (const nested of endpoint.getSelfAndDependencies()) result.add(nested);
            }
        }
        return result;
    }
}

export function isChainPath(value: unknown): value is ChainPath {
    return value instanceof ChainPath;
}

/** Metadata needed to interpret paths of a chain sort. */
export function chainMetaFromSort(name: string, chain: ChainSortMetadata): ChainSortMetadata {
    return { ...chain, chainSortName: name };
}

/**
 * Endpoints of one path element. Content artefacts expose the chain's declared
 * `left`/`right` dependency keys; chain artefacts (including nested paths) use
 * their derived `left`/`right` dependencies.
 */
export function pathElementEndpoints(
    element: Artefact,
    meta: ChainSortMetadata
): { left: Artefact; right: Artefact } {
    const left = element.dependencies[meta.leftDepKey] ?? element.dependencies.left;
    const right = element.dependencies[meta.rightDepKey] ?? element.dependencies.right;
    if (!left || !right) {
        throw new Error(
            `Consistency Check Failed: Path element '${element.data.label || element.sortName}' is missing its '${meta.leftDepKey}' / '${meta.rightDepKey}' endpoints.`
        );
    }
    return { left, right };
}

/** Derive the extremal endpoints of a whole path from its first and last elements. */
export function chainEndpoints(
    elements: readonly Artefact[],
    meta: ChainSortMetadata
): { left: Artefact; right: Artefact } {
    if (elements.length === 0) {
        throw new Error(`Consistency Check Failed: A chain path of sort '${meta.chainSortName}' cannot be empty.`);
    }
    const first = pathElementEndpoints(elements[0], meta);
    const last = pathElementEndpoints(elements[elements.length - 1], meta);
    return { left: first.left, right: last.right };
}

/** Whether consecutive path elements join at their extremal endpoints. */
export function isContiguousPath(
    elements: readonly Artefact[],
    meta: ChainSortMetadata,
    areEqual: (a: Artefact, b: Artefact) => boolean = (a, b) => a === b
): boolean {
    if (elements.length === 0) return false;
    try {
        for (let i = 0; i < elements.length - 1; i++) {
            const current = pathElementEndpoints(elements[i], meta);
            const next = pathElementEndpoints(elements[i + 1], meta);
            if (!areEqual(current.right, next.left)) return false;
        }
        return true;
    } catch {
        return false;
    }
}

/** Build a validated path, optionally with a caller-chosen id. */
export function createChainPath(
    elements: readonly Artefact[],
    meta: ChainSortMetadata,
    id?: string,
    layerId?: string,
    visible = true,
    areEqual: (a: Artefact, b: Artefact) => boolean = (a, b) => a === b
): ChainPath {
    if (!isContiguousPath(elements, meta, areEqual)) {
        throw new Error(`Consistency Check Failed: The selected path for chain sort '${meta.chainSortName}' is not contiguous.`);
    }
    const pathId = id ?? `path_${meta.chainSortName}_${elements.map(el => el.id).join('_')}`;
    return new ChainPath(pathId, [...elements], meta, layerId, visible);
}

/** Enumerate all content-sort and chain paths between `start` and `end` in `hostCandidates`. */
export function enumerateChainPaths(
    hostCandidates: readonly Artefact[],
    chainDef: ChainSortMetadata,
    start: Artefact,
    end: Artefact,
    matchesHost: (actual: Artefact, expected: Artefact) => boolean = (a, b) => a === b,
    areEqual: (a: Artefact, b: Artefact) => boolean = (a, b) => a === b,
    isAllowedElement?: (art: Artefact) => boolean,
    maxDepth = 15,
    maxResults = 50
): ChainPath[] {
    const results: ChainPath[] = [];

    const pool = hostCandidates.filter(art => {
        if (art.sortName !== chainDef.contentSortName && art.sortName !== chainDef.chainSortName) {
            return false;
        }
        if (isAllowedElement && !isAllowedElement(art)) {
            return false;
        }
        return true;
    });

    const stepInfo = (art: Artefact): { left: Artefact; right: Artefact } | null => {
        try {
            return pathElementEndpoints(art, chainDef);
        } catch {
            return null;
        }
    };

    const visitedElements = new Set<Artefact>();

    function dfs(currentVertex: Artefact, path: Artefact[]): void {
        if (results.length >= maxResults || path.length >= maxDepth) return;

        for (const cand of pool) {
            if (visitedElements.has(cand)) continue;
            const endpoints = stepInfo(cand);
            if (!endpoints) continue;
            if (!matchesHost(endpoints.left, currentVertex)) continue;

            visitedElements.add(cand);
            path.push(cand);

            if (matchesHost(endpoints.right, end)) {
                results.push(createChainPath([...path], chainDef, undefined, undefined, true, areEqual));
            }

            if (path.length < maxDepth) {
                dfs(endpoints.right, path);
            }

            path.pop();
            visitedElements.delete(cand);
        }
    }

    dfs(start, []);
    return results;
}

/** Recursively expand nested chain paths to their underlying path elements. */
export function flattenChainPath(path: ChainPath): Artefact[] {
    const result: Artefact[] = [];
    for (const element of path.elements) {
        if (element instanceof ChainPath) result.push(...flattenChainPath(element));
        else result.push(element);
    }
    return result;
}

export function chainPathSummary(path: ChainPath): string {
    return flattenChainPath(path).map(el => el.data.label || el.sortName).join(' → ');
}

/** All real artefacts referenced by a dependency value (paths expand to elements). */
export function dependencyArtefacts(values: Iterable<unknown>): Artefact[] {
    const result: Artefact[] = [];
    for (const value of values) {
        if (!(value instanceof Artefact)) continue;
        if (value instanceof ChainPath) result.push(...flattenChainPath(value));
        else result.push(value);
    }
    return result;
}
