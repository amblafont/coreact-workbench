import {
    artefactChildren, processWhenReady
} from '../artefact.svelte.ts';
import type { Artefact, Layer } from '../artefact.svelte.ts';
import { isChainPath, createChainPath, flattenChainPath } from '../chainPaths';
import { Drawing } from '../drawing.svelte.ts';
import type { RuleApplication } from './types';

/**
 * Order artefacts by their sort's position in `SortStore.getSortNames()`, keeping
 * the given order among artefacts of the same sort.
 *
 * This is enough to satisfy the one requirement the pattern matcher has on
 * ordering: when an artefact is filled in, the artefacts it depends on are already
 * assigned, because any dependency's sort is declared before this artefact's sort.
 * Sorts cannot depend on themselves, so there is no ordering to fail here.
 */
export function orderPatternBySort(pattern: Artefact[], rank: Map<string, number>): Artefact[] {
    const rankOf = (a: Artefact): number => {
        const r = rank.get(a.sortName);
        return r === undefined ? Number.MAX_SAFE_INTEGER : r;
    };
    return pattern
        .map((artefact, i) => ({ artefact, i }))
        .sort((l, r) => rankOf(l.artefact) - rankOf(r.artefact) || l.i - r.i)
        .map(entry => entry.artefact);
}

export function applicationsEquivalent(
    areEqual: (a: Artefact, b: Artefact, layerId: string) => boolean,
    patternSet: Set<Artefact>,
    a: RuleApplication,
    b: RuleApplication,
    flexible: boolean
): boolean {
    for (const p of patternSet) {
        const img1 = a.matchedArtefacts.get(p);
        const img2 = b.matchedArtefacts.get(p);
        if (!img1 || !img2) return false;
        if (isChainPath(img1) && isChainPath(img2)) {
            if (img1.elements.length !== img2.elements.length) return false;
            for (let i = 0; i < img1.elements.length; i++) {
                const el1 = img1.elements[i];
                const el2 = img2.elements[i];
                if (flexible ? el1 !== el2 && !areEqual(el1, el2, el1.layerId) : el1 !== el2) return false;
            }
        } else if (isChainPath(img1) || isChainPath(img2)) {
            return false;
        } else if (flexible ? img1 !== img2 && !areEqual(img1, img2, img1.layerId) : img1 !== img2) {
            return false;
        }
    }
    return true;
}

export function hostRootLayerIdOf(artefacts: Artefact[]): string {
    return artefacts.length > 0 ? artefacts[0].layerId : "root";
}

export function cloneDrawing(host: Drawing): { clone: Drawing; origToClone: Map<Artefact, Artefact> } {
    const clone = new Drawing(host.sortStore);
    clone.clear(false);
    const origToClone = new Map<Artefact, Artefact>();

    // Restore layers in parent-before-child order.
    processWhenReady(
        host.getAllLayers(),
        l => l.parentId === null || clone.getLayer(l.parentId) !== undefined,
        l => {
            clone.addLayer(l.id, l.name, l.parentId, l.color, l.colorEnabled, l.visible);
        },
        () => {
            throw new Error("Consistency Check Failed: Could not restore layer hierarchy while cloning drawing.");
        }
    );

    // Restore artefacts in dependency order.
    processWhenReady(
        host.getArtefacts(),
        a => Object.values(a.dependencies).every(dep => origToClone.has(dep)),
        a => {
            if (a.sortName === "Equality") {
                const children = artefactChildren(a)
                    .map(c => origToClone.get(c))
                    .filter((c): c is Artefact => c !== undefined);
                const uniqueChildren = Array.from(new Set(children));
                if (uniqueChildren.length >= 2) {
                    const deps: Record<string, Artefact> = {};
                    uniqueChildren.forEach((c, i) => { deps[`${i}`] = c; });
                    const copy = clone.adoptArtefact(
                        a.id,
                        a.sortName,
                        deps,
                        JSON.parse(JSON.stringify(a.data)),
                        a.layerId
                    );
                    origToClone.set(a, copy);
                }
            } else {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const copy = origToClone.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    copiedDeps[key] = copy;
                }
                const copy = clone.adoptArtefact(a.id, a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), a.layerId);
                origToClone.set(a, copy);
            }
        },
        () => {
            throw new Error("Consistency Check Failed: Could not resolve dependencies while cloning drawing.");
        }
    );

    return { clone, origToClone };
}

type DepLookup = (dep: Artefact) => Artefact | undefined;

export function resolveMatchedDependency(dep: Artefact, lookup: DepLookup): Artefact | undefined {
    if (isChainPath(dep)) {
        const elements: Artefact[] = [];
        for (const element of dep.elements) {
            const resolved = lookup(element);
            if (!resolved) return undefined;
            if (isChainPath(resolved)) {
                elements.push(...flattenChainPath(resolved));
            } else {
                elements.push(resolved);
            }
        }
        try {
            return createChainPath(elements, dep.chainMeta);
        } catch {
            return undefined;
        }
    }
    return lookup(dep);
}

export function resolveHostRootId(
    ruleRoot: Layer,
    ruleArts: Artefact[],
    match: Map<Artefact, Artefact>,
    hostRoots: Layer[]
): string {
    const anchorLayerIds = new Set<string>();
    for (const a of ruleArts) {
        for (const dep of Object.values(a.dependencies)) {
            if (dep.layerId !== ruleRoot.id) continue;
            const resolved = resolveMatchedDependency(dep, d => match.get(d));
            if (resolved) {
                anchorLayerIds.add(resolved.layerId);
            }
        }
    }
    if (anchorLayerIds.size === 0) {
        return hostRoots[0].id;
    } else if (anchorLayerIds.size === 1) {
        return Array.from(anchorLayerIds)[0];
    } else {
        throw new Error("Consistency Check Failed: Matched artefacts span multiple root layers; cannot determine target layer.");
    }
}
