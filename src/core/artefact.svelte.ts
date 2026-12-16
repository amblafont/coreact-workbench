import type { D3Context } from '../types';
import { getRelativePositionMeta } from './sorts';
import type { SortDefinition } from './sorts';
import type { Drawing } from './drawing.svelte.ts';

export class Layer {
    public id: string;
    public name = $state<string>('');
    public parentId = $state<string | null>(null);
    public color = $state<string>('#3498db');
    public colorEnabled = $state(false);
    public visible = $state(true);

    constructor(
        id: string,
        name: string,
        parentId: string | null = null,
        color: string = "#3498db",
        colorEnabled: boolean = false,
        visible: boolean = true
    ) {
        this.id = id;
        this.name = name;
        this.parentId = parentId;
        this.color = color;
        this.colorEnabled = colorEnabled;
        this.visible = visible;
    }
}

/** Resolve a dependency path (e.g. `["1", "source"]`) on an artefact. */
export function resolveDependencyPath(art: Artefact, path: string[]): Artefact {
    const resolved = tryResolveDependencyPath(art, path);
    if (!resolved) {
        throw new Error(`Consistency Check Failed: Artefact '${art.data.label || art.sortName}' is missing a dependency required by a sort equation.`);
    }
    return resolved;
}

/** Non-throwing variant used while a rule match is only partially assigned. */
export function tryResolveDependencyPath(art: Artefact, path: string[]): Artefact | undefined {
    let current: Artefact | undefined = art;
    for (const segment of path) {
        current = current?.dependencies[segment];
        if (!current) return undefined;
    }
    return current;
}

/**
 * Process `items` one at a time, always taking the first remaining item whose
 * dependencies are ready, until every item has been processed.
 *
 * `process` is what makes later items ready, so readiness is re-checked after each
 * step. When no remaining item is ready the order cannot be satisfied and `onStuck`
 * is called with the items that are left; it is expected not to return.
 */
export function processWhenReady<T>(
    items: readonly T[],
    isReady: (item: T) => boolean,
    process: (item: T) => void,
    onStuck: (remaining: T[]) => never
): void {
    const remaining = [...items];
    while (remaining.length > 0) {
        const idx = remaining.findIndex(isReady);
        if (idx === -1) {
            onStuck(remaining);
        }
        process(remaining.splice(idx, 1)[0]);
    }
}

/**
 * The legal primitive values for a sort's data attributes, matching the
 * attribute types "number", "string", "boolean" and "position".
 */
export type DataAttributeValue = string | number | boolean | [number, number];

/**
 * Precomputed reverse-dependency lookup used to inject a boolean field per
 * parent sort (a sort with exactly one dependency of the artefact's sort)
 * into resolved data. Built once per `Drawing.draw` call.
 */
export interface ReverseDependencyInfo {
    /** sortName -> names of parent sorts that have exactly one dependency of that sort */
    fieldsFor: Map<string, string[]>;
    /** artefact -> set of parent sort names that have a visible artefact depending on it */
    present: Map<Artefact, Set<string>>;
}

export class Artefact {
    public svgElement: D3Context | null = null; // Store the rendered SVG element
    public readonly id: string;
    public sortName = $state<string>('');
    public dependencies = $state.raw<Record<string, Artefact>>({});
    public data = $state<Record<string, any>>({});
    protected drawFunction: (data: any, context: D3Context) => D3Context | null;
    public layerId = $state<string>('root');
    public visible = $state(true);

    constructor(
        id: string,
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        drawFunction: (data: any, context: D3Context) => D3Context | null,
        layerId: string = "root",
        visible: boolean = true
    ) {
        this.id = id;
        this.sortName = sortName;
        this.dependencies = dependencies;
        this.data = data;
        this.drawFunction = drawFunction;
        this.layerId = layerId;
        this.visible = visible;
    }

    getResolvedData(
        isLayerVisible?: (layerId: string) => boolean,
        reverseInfo?: ReverseDependencyInfo,
        sortDef?: SortDefinition,
        getSortDef?: (sortName: string) => SortDefinition | undefined
    ): Record<string, any> {
        const result = { ...this.data };
        if (reverseInfo) {
            const parentFields = reverseInfo.fieldsFor.get(this.sortName);
            if (parentFields) {
                const presentSorts = reverseInfo.present.get(this);
                for (const field of parentFields) {
                    if (field in result || field in this.dependencies) continue;
                    result[field] = presentSorts?.has(field) ?? false;
                }
            }
        }
        for (const [key, depArtefact] of Object.entries(this.dependencies)) {
            const depSortDef = getSortDef ? getSortDef(depArtefact.sortName) : undefined;
            result[key] = depArtefact.getResolvedData(isLayerVisible, reverseInfo, depSortDef, getSortDef);
        }
        if (sortDef?.chain) {
            if (result.left !== undefined) {
                result[sortDef.chain.leftDepKey] = result.left;
            }
            if (result.right !== undefined) {
                result[sortDef.chain.rightDepKey] = result.right;
            }
        }
        // Resolve relativePosition fields: add offset to the dependency's position
        if (sortDef) {
            for (const [attrName, attrType] of Object.entries(sortDef.attributes)) {
                const rpMeta = getRelativePositionMeta(attrType);
                if (!rpMeta) continue;
                const offset = result[attrName];
                if (!Array.isArray(offset) || offset.length !== 2) continue;
                const [depKey, fieldPath] = rpMeta.target.split(".");
                let resolved: any = result[depKey];
                for (const segment of fieldPath.split(".")) {
                    resolved = resolved?.[segment];
                }
                if (Array.isArray(resolved) && resolved.length === 2) {
                    result[attrName] = [resolved[0] + offset[0], resolved[1] + offset[1]];
                }
            }
        }
        return result;
    }

    getSelfAndDependencies(): Set<Artefact> {
        const result = new Set<Artefact>();
        result.add(this);
        for (const depArtefact of Object.values(this.dependencies)) {
            for (const nestedDep of depArtefact.getSelfAndDependencies()) {
                result.add(nestedDep);
            }
        }
        return result;
    }

    draw(context: D3Context, isLayerVisible?: (layerId: string) => boolean, reverseInfo?: ReverseDependencyInfo, sortDef?: SortDefinition, getSortDef?: (sortName: string) => SortDefinition | undefined): void {
        const drawFn = (sortDef && sortDef.drawFunction) ? sortDef.drawFunction : this.drawFunction;
        this.svgElement = drawFn(this.getResolvedData(isLayerVisible, reverseInfo, sortDef, getSortDef), context);
    }
}

export class EqualityArtefact extends Artefact {
    public children = $state.raw<Artefact[]>([]);

    constructor(
        id: string,
        children: Artefact[],
        data: Record<string, any> = {},
        layerId: string = "root",
        visible: boolean = true
    ) {
        const deps: Record<string, Artefact> = {};
        children.forEach((child, idx) => {
            deps[`${idx}`] = child;
        });
        super(id, "Equality", deps, data, () => null, layerId, visible);
        this.children = [...children];
    }

    public setChildren(newChildren: Artefact[]): void {
        this.children = [...newChildren];
        const newDeps: Record<string, Artefact> = {};
        this.children.forEach((child, idx) => {
            newDeps[`${idx}`] = child;
        });
        this.dependencies = newDeps;
    }
}

export function artefactChildren(art: Artefact): Artefact[] {
    return art instanceof EqualityArtefact
        ? art.children
        : Object.values(art.dependencies);
}

// Build the undirected equality-connexity graph over a list of artefacts,
// restricted to equality artefacts living in ancestor layers of `layerId`.
export function buildEqualityAdjacencyFor(
    artefacts: readonly Artefact[],
    allowedAncestors: Set<string>
): Map<Artefact, Set<Artefact>> {
    const adj = new Map<Artefact, Set<Artefact>>();
    for (const art of artefacts) {
        if (art.sortName === "Equality" && allowedAncestors.has(art.layerId)) {
            const children = artefactChildren(art);
            for (let i = 0; i < children.length; i++) {
                for (let j = i + 1; j < children.length; j++) {
                    const c1 = children[i];
                    const c2 = children[j];
                    if (!adj.has(c1)) adj.set(c1, new Set());
                    if (!adj.has(c2)) adj.set(c2, new Set());
                    adj.get(c1)!.add(c2);
                    adj.get(c2)!.add(c1);
                }
            }
        }
    }
    return adj;
}

export function isEqualityConnected(adj: Map<Artefact, Set<Artefact>>, a: Artefact, b: Artefact): boolean {
    if (a === b) return true;
    if (!adj.has(a)) return false;

    const visited = new Set<Artefact>();
    const queue: Artefact[] = [a];
    visited.add(a);

    while (queue.length > 0) {
        const current = queue.shift()!;
        if (current === b) return true;
        const neighbors = adj.get(current);
        if (neighbors) {
            for (const neighbor of neighbors) {
                if (!visited.has(neighbor)) {
                    visited.add(neighbor);
                    queue.push(neighbor);
                }
            }
        }
    }

    return false;
}

export function buildEqualityAdjacency(host: Drawing, layerId: string): Map<Artefact, Set<Artefact>> {
    return buildEqualityAdjacencyFor(host.getArtefacts(), host.getAncestors(layerId));
}
