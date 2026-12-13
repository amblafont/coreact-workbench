import type { Drawing } from './drawing.svelte.ts';
import { artefactChildren } from './artefact.svelte.ts';
import type { SortDefinition, SortStore } from './sorts';
import {
    PathUnifier,
    collectEquationClasses,
    unifyEquationPaths
} from './pathEquations';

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

function pathEndpointSortName(
    rootDependencies: Record<string, string>,
    path: string[],
    sortStore: SortStore
): string | null {
    let currentDependencies = rootDependencies;
    let endpointSortName = '';
    for (const segment of path) {
        const depSortName = currentDependencies[segment];
        if (!depSortName) return null;
        const depSort = sortStore.getSort(depSortName);
        if (!depSort) return null;
        currentDependencies = depSort.dependencies;
        endpointSortName = depSortName;
    }
    return endpointSortName || null;
}

function canUseAsEquationPath(
    rootDependencies: Record<string, string>,
    path: string[],
    sortStore: SortStore
): { ok: true; endpointSortName: string } | { ok: false; reason: string } {
    if (path.length < 2) return { ok: false, reason: `path '${path.join('.')}' has depth < 2` };
    const endpointSortName = pathEndpointSortName(rootDependencies, path, sortStore);
    if (!endpointSortName) return { ok: false, reason: `path '${path.join('.')}' does not resolve in the inferred signature` };
    // Non-leaf endpoints are allowed; non-leaf equations imply equality of
    // corresponding sub-dependencies.
    return { ok: true, endpointSortName };
}

function eqKey(paths: string[][]): string {
    return paths.map(p => p.join('.')).slice().sort().join(' = ');
}

function maxPathDepth(paths: string[][]): number {
    return Math.max(...paths.map(p => p.length));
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
    const candidateEquations: string[][][] = [];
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

        let endpointSortName: string | null = null;
        for (const p of uniq) {
            const check = canUseAsEquationPath(dependencies, p, sortStore);
            if (!check.ok) {
                throw new Error(`Cannot create a sort from the root layer: ${context} produces an unsupported equation path (${check.reason}).`);
            }
            if (endpointSortName === null) endpointSortName = check.endpointSortName;
            else if (endpointSortName !== check.endpointSortName) {
                throw new Error(`Cannot create a sort from the root layer: ${context} equates paths of different sorts ('${endpointSortName}' and '${check.endpointSortName}').`);
            }
        }

        const key = eqKey(uniq);
        if (seenEq.has(key)) return;
        seenEq.add(key);
        candidateEquations.push(uniq);
    }

    function visit(art: import('./artefact.svelte.ts').Artefact, path: string[]): void {
        const existing = representativePathByArtefact.get(art);
        if (existing) {
            addEquation([existing, path], `shared dependency '${typeof art.data.label === 'string' && art.data.label ? art.data.label : art.sortName}'`);
            // Don't recurse: descendant equations would be redundant with this
            // (possibly non-leaf) equation and are implied by it.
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

    // Seed the unifier with equations declared by the dependency sorts. These
    // hold for every instance of the inferred signature and must not be emitted
    // again as inferred equations.
    const signature: SortDefinition = {
        name: '__inferred_sort__',
        dependencies,
        attributes: {},
        drawFunction: () => null,
        equations: []
    };
    const unifier = new PathUnifier();
    collectEquationClasses(sortStore, signature, [], unifier);

    // Process more general (shallower) equations first so that a non-leaf
    // equation subsumes any descendant equations inferred from the same
    // identification.
    const ordered = candidateEquations
        .slice()
        .sort((a, b) => maxPathDepth(a) - maxPathDepth(b) || eqKey(a).localeCompare(eqKey(b)));

    const kept: string[][][] = [];
    for (const cand of ordered) {
        const firstRoot = unifier.find(cand[0]);
        if (cand.every(p => unifier.find(p) === firstRoot)) continue;
        kept.push(cand);
        unifyEquationPaths(unifier, sortStore, signature, cand);
    }

    const equationStrings = kept
        .map(paths => paths
            .slice()
            .sort((a, b) => a.join('.').localeCompare(b.join('.')))
            .map(p => p.join('.'))
            .join(' = '))
        .sort((a, b) => a.localeCompare(b));

    return { dependencies, equations: equationStrings, keysByArtefactId };
}
