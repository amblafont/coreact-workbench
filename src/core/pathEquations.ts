import type { SortDefinition, SortStore } from './sorts';

export type DependencyPath = string[];

function pathKey(path: DependencyPath): string {
    return JSON.stringify(path);
}

/** Union-find over dependency paths, used to canonicalize sort equations. */
export class PathUnifier {
    private readonly parent = new Map<string, string>();

    find(path: DependencyPath): string {
        const key = pathKey(path);
        const current = this.parent.get(key);
        if (!current) {
            this.parent.set(key, key);
            return key;
        }
        if (current === key) {
            return key;
        }
        const root = this.find(JSON.parse(current) as DependencyPath);
        this.parent.set(key, root);
        return root;
    }

    union(a: DependencyPath, b: DependencyPath): void {
        const rootA = this.find(a);
        const rootB = this.find(b);
        if (rootA !== rootB) {
            this.parent.set(rootB, rootA);
        }
    }
}

function getSort(sortStore: SortStore, name: string): SortDefinition {
    const def = sortStore.getSort(name);
    if (!def) {
        throw new Error(`Consistency Check Failed: Sort '${name}' is not defined.`);
    }
    return def;
}

function resolvePathSortName(sortStore: SortStore, def: SortDefinition, path: DependencyPath): string | null {
    let current: SortDefinition = def;
    let sortName = "";
    for (const segment of path) {
        const depSortName = current.dependencies[segment];
        if (!depSortName) return null;
        const depSort = sortStore.getSort(depSortName);
        if (!depSort) return null;
        current = depSort;
        sortName = depSortName;
    }
    return sortName || null;
}

function collectRelativeDependencyPaths(sortStore: SortStore, sortName: string, prefix: DependencyPath = []): DependencyPath[] {
    const def = sortStore.getSort(sortName);
    if (!def) return [];
    const out: DependencyPath[] = [];
    for (const [depKey, depSortName] of Object.entries(def.dependencies)) {
        const p = [...prefix, depKey];
        out.push(p);
        out.push(...collectRelativeDependencyPaths(sortStore, depSortName, p));
    }
    return out;
}

/**
 * Union the paths of one equation, including the descendant paths implied by
 * non-leaf endpoints. `prefix` is prepended to every path, allowing the same
 * equation to be instantiated under a nested sort.
 */
export function unifyEquationPaths(
    unifier: PathUnifier,
    sortStore: SortStore,
    def: SortDefinition,
    equationPaths: DependencyPath[],
    prefix: DependencyPath = []
): void {
    const paths = equationPaths.map(path => [...prefix, ...path]);
    for (let i = 1; i < paths.length; i++) {
        unifier.union(paths[0], paths[i]);
    }
    // Lower non-leaf equations to component path unifications.
    for (let i = 0; i < equationPaths.length; i++) {
        for (let j = i + 1; j < equationPaths.length; j++) {
            const a = equationPaths[i];
            const b = equationPaths[j];
            const aSort = resolvePathSortName(sortStore, def, a);
            const bSort = resolvePathSortName(sortStore, def, b);
            if (!aSort || !bSort || aSort !== bSort) continue;
            for (const rel of collectRelativeDependencyPaths(sortStore, aSort)) {
                unifier.union([...prefix, ...a, ...rel], [...prefix, ...b, ...rel]);
            }
        }
    }
}

/**
 * Collect equalities declared by a sort together with those declared by its
 * dependencies. Dependency sorts are already validated when declared, so their
 * paths can be prefixed onto the current sort's dependency tree.
 *
 * For non-leaf endpoint equations, also unify corresponding descendant paths
 * (same relative dependency keys), since equality of a structured dependency
 * implies equality of its components.
 */
export function collectEquationClasses(
    sortStore: SortStore,
    def: SortDefinition,
    prefix: DependencyPath,
    unifier: PathUnifier
): void {
    for (const equation of def.equations) {
        unifyEquationPaths(unifier, sortStore, def, equation.paths, prefix);
    }
    for (const [depKey, depSortName] of Object.entries(def.dependencies)) {
        collectEquationClasses(sortStore, getSort(sortStore, depSortName), [...prefix, depKey], unifier);
    }
}
