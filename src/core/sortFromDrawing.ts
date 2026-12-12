import type { Drawing } from './drawing.svelte.ts';
import { artefactChildren } from './artefact.svelte.ts';
import type { SortStore } from './sorts';

export interface InferredSortFromDrawing {
    dependencies: Record<string, string>;
    equations: string[];
    keysByArtefactId: Record<string, string>;
}

function leafLocalName(sortName: string): string {
    const parts = sortName.split('.');
    return parts[parts.length - 1] || sortName;
}

function sanitizeKey(raw: string): string {
    const cleaned = raw
        .trim()
        .replace(/[^A-Za-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (!cleaned) return '';
    return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function uniqueKey(base: string, used: Set<string>): string {
    let key = base;
    let i = 2;
    while (used.has(key)) key = `${base}_${i++}`;
    used.add(key);
    return key;
}

function pathLeafSortName(
    rootDependencies: Record<string, string>,
    path: string[],
    sortStore: SortStore
): { leafSortName: string; leafHasDependencies: boolean } | null {
    let currentDependencies = rootDependencies;
    let leafSortName = '';
    for (const segment of path) {
        const depSortName = currentDependencies[segment];
        if (!depSortName) return null;
        const depSort = sortStore.getSort(depSortName);
        if (!depSort) return null;
        currentDependencies = depSort.dependencies;
        leafSortName = depSortName;
    }
    const leafSort = sortStore.getSort(leafSortName);
    if (!leafSort) return null;
    return { leafSortName: leafSort.name, leafHasDependencies: Object.keys(leafSort.dependencies).length > 0 };
}

function canUseAsEquationPath(
    rootDependencies: Record<string, string>,
    path: string[],
    sortStore: SortStore
): { ok: true; leafSortName: string } | { ok: false; reason: string } {
    if (path.length < 2) return { ok: false, reason: `path '${path.join('.')}' has depth < 2` };
    const leaf = pathLeafSortName(rootDependencies, path, sortStore);
    if (!leaf) return { ok: false, reason: `path '${path.join('.')}' does not resolve in the inferred signature` };
    if (leaf.leafHasDependencies) {
        return { ok: false, reason: `path '${path.join('.')}' must end at a dependency with no dependencies of its own` };
    }
    return { ok: true, leafSortName: leaf.leafSortName };
}

function eqKey(paths: string[][]): string {
    return paths.map(p => p.join('.')).slice().sort().join(' = ');
}

export function inferSortFromRootLayer(drawing: Drawing, sortStore: SortStore): InferredSortFromDrawing {
    const rootLayer = drawing.getAllLayers().find(layer => layer.parentId === null) ?? drawing.getLayer('root');
    const rootLayerId = rootLayer?.id ?? 'root';
    const rootArtefacts = drawing.getArtefacts().filter(art => art.layerId === rootLayerId);

    const candidates = rootArtefacts.filter(art => art.sortName !== 'Equality');
    if (candidates.length === 0) {
        throw new Error("Cannot create a sort from the root layer: no non-equality artefacts were found.");
    }

    const topLevel = candidates.filter(art =>
        !candidates.some(other => other !== art && Object.values(other.dependencies).some(dep => dep === art))
    );
    if (topLevel.length === 0) {
        throw new Error("Cannot create a sort from the root layer: no top-level artefacts were found.");
    }

    const usedKeys = new Set<string>();
    const dependencies: Record<string, string> = {};
    const keysByArtefactId: Record<string, string> = {};
    for (const art of topLevel) {
        const label = typeof art.data.label === 'string' ? art.data.label : '';
        const base = sanitizeKey(label) || sanitizeKey(leafLocalName(art.sortName).toLowerCase()) || 'dep';
        const key = uniqueKey(base, usedKeys);
        dependencies[key] = art.sortName;
        keysByArtefactId[art.id] = key;
    }

    const representativePathByArtefact = new Map<import('./artefact.svelte.ts').Artefact, string[]>();
    const equations: string[][][] = [];
    const seenEq = new Set<string>();

    function addEquation(paths: string[][], context: string): void {
        const uniq: string[][] = [];
        const seenPaths = new Set<string>();
        for (const p of paths) {
            const k = p.join('.');
            if (seenPaths.has(k)) continue;
            seenPaths.add(k);
            uniq.push(p);
        }
        if (uniq.length < 2) return;

        let leafSortName: string | null = null;
        for (const p of uniq) {
            const check = canUseAsEquationPath(dependencies, p, sortStore);
            if (!check.ok) {
                throw new Error(`Cannot create a sort from the root layer: ${context} produces an unsupported equation path (${check.reason}).`);
            }
            if (leafSortName === null) leafSortName = check.leafSortName;
            else if (leafSortName !== check.leafSortName) {
                throw new Error(`Cannot create a sort from the root layer: ${context} equates paths of different sorts ('${leafSortName}' and '${check.leafSortName}').`);
            }
        }

        const key = eqKey(uniq);
        if (seenEq.has(key)) return;
        seenEq.add(key);
        equations.push(uniq);
    }

    function visit(art: import('./artefact.svelte.ts').Artefact, path: string[]): void {
        const existing = representativePathByArtefact.get(art);
        if (existing) {
            addEquation([existing, path], `shared dependency '${typeof art.data.label === 'string' && art.data.label ? art.data.label : art.sortName}'`);
            return;
        }
        representativePathByArtefact.set(art, path);
        const def = sortStore.getSort(art.sortName);
        if (!def) return;
        for (const [childKey, child] of Object.entries(art.dependencies)) {
            if (!child) continue;
            if (!(childKey in def.dependencies)) continue;
            visit(child, [...path, childKey]);
        }
    }

    for (const art of topLevel) {
        visit(art, [keysByArtefactId[art.id]]);
    }

    for (const eq of rootArtefacts.filter(art => art.sortName === 'Equality')) {
        const paths: string[][] = [];
        for (const child of artefactChildren(eq)) {
            const p = representativePathByArtefact.get(child);
            if (p) paths.push(p);
        }
        if (paths.length >= 2) {
            addEquation(paths, `equality artefact '${typeof eq.data.label === 'string' && eq.data.label ? eq.data.label : eq.id}'`);
        } else {
            const unresolved = artefactChildren(eq).filter(child => !representativePathByArtefact.get(child));
            if (unresolved.length > 0 && artefactChildren(eq).length >= 2) {
                // If equality touches something outside inferred reachable graph, report clearly.
                throw new Error(
                    `Cannot create a sort from the root layer: equality artefact '${typeof eq.data.label === 'string' && eq.data.label ? eq.data.label : eq.id}' references artefacts that are not reachable from top-level root artefacts.`
                );
            }
        }
    }

    const equationStrings = equations
        .map(paths => paths.map(p => p.join('.')).join(' = '))
        .sort((a, b) => a.localeCompare(b));

    return { dependencies, equations: equationStrings, keysByArtefactId };
}
