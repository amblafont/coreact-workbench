import type { Drawing } from '../drawing.svelte.ts';
import {
    Artefact,
    EqualityArtefact,
    artefactChildren,
    buildEqualityAdjacency,
    isEqualityConnected
} from '../artefact.svelte.ts';
import { isChainPath } from '../chainPaths';
import { validateEqualityDependencies } from './validation';

export function areEqual(drawing: Drawing, a: Artefact, b: Artefact, layerId: string): boolean {
    if (a === b) return true;
    return isEqualityConnected(buildEqualityAdjacency(drawing, layerId), a, b);
}

export function addEqualityArtefactUnchecked(
    drawing: Drawing,
    children: Artefact[],
    layerId: string,
    data: Record<string, any> = {},
    visible: boolean = true
): EqualityArtefact {
    for (const child of children) {
        if (drawing.sortStore.getSort(child.sortName)?.chain !== undefined || isChainPath(child)) {
            throw new Error(`Consistency Check Failed: Equalities involving chain artefacts or chain paths of sort '${child.sortName}' are disallowed.`);
        }
    }
    const eq = new EqualityArtefact(drawing.mintId(), children, data, layerId, visible);
    drawing.getArtefacts().push(eq);
    consolidateEqualities(drawing, layerId, new Set([eq]));
    return eq;
}

export function newEqualityArtefact(
    drawing: Drawing,
    artefacts: Artefact[],
    layerId?: string,
    data: Record<string, any> = {},
    visible: boolean = true
): EqualityArtefact {
    const layers = drawing.getLayersMap();
    const targetLayerId = layerId || (layers.size > 0 ? Array.from(layers.keys())[0] : "root");
    if (!layers.has(targetLayerId)) {
        throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
    }

    const inputSet = new Set(artefacts);
    if (inputSet.size < 2) {
        throw new Error("Consistency Check Failed: An equality artefact must connect at least two distinct artefacts.");
    }
    for (const art of inputSet) {
        if (drawing.sortStore.getSort(art.sortName)?.chain !== undefined || isChainPath(art)) {
            throw new Error(`Consistency Check Failed: Equalities involving chain artefacts or chain paths of sort '${art.sortName}' are disallowed.`);
        }
    }

    // Search for overlapping equality artefacts on the exact SAME layer
    const sameLayerEqualities = drawing.getArtefacts().filter(
        art => (art instanceof EqualityArtefact || art.sortName === "Equality") && art.layerId === targetLayerId
    );

    const overlapping: Artefact[] = [];
    for (const eq of sameLayerEqualities) {
        const children = artefactChildren(eq);
        if (children.some(c => inputSet.has(c))) {
            overlapping.push(eq);
        }
    }

    if (overlapping.length > 0) {
        const combinedChildrenSet = new Set<Artefact>(inputSet);
        for (const eq of overlapping) {
            const children = artefactChildren(eq);
            children.forEach(c => combinedChildrenSet.add(c));
        }

        const combinedChildren = Array.from(combinedChildrenSet);
        validateEqualityDependencies(drawing, combinedChildren, targetLayerId);

        const mainEq = overlapping[0];
        let resultEq: EqualityArtefact;
        if (mainEq instanceof EqualityArtefact) {
            mainEq.setChildren(combinedChildren);
            Object.assign(mainEq.data, data);
            if (visible !== undefined) mainEq.visible = visible;
            resultEq = mainEq;
        } else {
            const idx = drawing.getArtefacts().indexOf(mainEq);
            resultEq = new EqualityArtefact(drawing.mintId(), combinedChildren, { ...mainEq.data, ...data }, targetLayerId, visible);
            if (idx !== -1) drawing.getArtefacts()[idx] = resultEq;
        }

        for (let i = 1; i < overlapping.length; i++) {
            const toRemove = overlapping[i];
            drawing.replaceArtefacts(drawing.getArtefacts().filter(a => a !== toRemove));
        }

        consolidateEqualities(drawing, targetLayerId, new Set([resultEq]));
        return resultEq;
    } else {
        const initialChildren = Array.from(inputSet);
        validateEqualityDependencies(drawing, initialChildren, targetLayerId);

        const newEq = new EqualityArtefact(drawing.mintId(), initialChildren, data, targetLayerId, visible);
        drawing.getArtefacts().push(newEq);
        consolidateEqualities(drawing, targetLayerId, new Set([newEq]));
        return newEq;
    }
}

export function removeEqualityChild(drawing: Drawing, eq: Artefact, childToRemove: Artefact): void {
    if (eq.sortName !== "Equality") return;

    drawing.validatedMutation(() => {
        const currentChildren = artefactChildren(eq);
        const remaining = currentChildren.filter(c => c !== childToRemove);
        if (remaining.length < 2) {
            drawing.replaceArtefacts(drawing.getArtefacts().filter(art => art !== eq));
        } else {
            applyEqualityChildren(eq, remaining);
        }
        consolidateEqualities(drawing, eq.layerId);
    });
}

// Set the equalized children of an equality artefact, mirroring them into
// its numeric-string dependency keys (matching EqualityArtefact semantics).
function applyEqualityChildren(eq: Artefact, children: Artefact[]): void {
    if (eq instanceof EqualityArtefact) {
        eq.setChildren(children);
    } else {
        const newDeps: Record<string, Artefact> = {};
        children.forEach((child, idx) => {
            newDeps[`${idx}`] = child;
        });
        eq.dependencies = newDeps;
    }
}

// Merge any equality artefacts that share at least one child, restricted to
// equalities living on the same layer. Each connected component collapses
// into a single equality whose children are the ordered union of the
// component's children. The surviving equality is the first member in
// artefact order, unless `preferredSurvivors` names a member of the
// component (so callers can keep a live reference to the equality they
// just added/moved). Components whose union fails validation are left
// unmerged rather than throwing.
export function consolidateEqualities(
    drawing: Drawing,
    layerId?: string,
    preferredSurvivors?: ReadonlySet<Artefact>
): void {
    const eqs = drawing.getArtefacts().filter(art => art.sortName === "Equality" && (!layerId || art.layerId === layerId));
    if (eqs.length < 2) return;

    const byLayer = new Map<string, Artefact[]>();
    for (const eq of eqs) {
        const list = byLayer.get(eq.layerId);
        if (list) {
            list.push(eq);
        } else {
            byLayer.set(eq.layerId, [eq]);
        }
    }

    const removed = new Set<Artefact>();

    for (const [, list] of byLayer) {
        const n = list.length;
        const parent: number[] = Array.from({ length: n }, (_, i) => i);
        const find = (i: number): number => {
            while (parent[i] !== i) {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            return i;
        };
        const union = (a: number, b: number): void => {
            const ra = find(a);
            const rb = find(b);
            if (ra !== rb) parent[ra] = rb;
        };

        const childrenLists = list.map(eq => artefactChildren(eq));
        for (let i = 0; i < n; i++) {
            const setI = new Set(childrenLists[i]);
            for (let j = i + 1; j < n; j++) {
                if (childrenLists[j].some(c => setI.has(c))) {
                    union(i, j);
                }
            }
        }

        const components = new Map<number, number[]>();
        for (let i = 0; i < n; i++) {
            const r = find(i);
            const comp = components.get(r);
            if (comp) {
                comp.push(i);
            } else {
                components.set(r, [i]);
            }
        }

        for (const [, members] of components) {
            if (members.length < 2) continue;

            const combined: Artefact[] = [];
            const seen = new Set<Artefact>();
            for (const mi of members) {
                for (const child of childrenLists[mi]) {
                    if (!seen.has(child)) {
                        seen.add(child);
                        combined.push(child);
                    }
                }
            }
            if (combined.length < 2) continue;

            const survivorIdx = members.find(i => preferredSurvivors?.has(list[i])) ?? members[0];
            try {
                validateEqualityDependencies(drawing, combined, list[survivorIdx].layerId);
            } catch {
                continue;
            }

            applyEqualityChildren(list[survivorIdx], combined);
            for (const mi of members) {
                if (mi !== survivorIdx) removed.add(list[mi]);
            }
        }
    }

    if (removed.size > 0) {
        drawing.replaceArtefacts(drawing.getArtefacts().filter(art => !removed.has(art)));
    }
}

export function areDependenciesEqual(a1: Artefact, a2: Artefact): boolean {
    if (a1.sortName !== a2.sortName) {
        return false;
    }

    const keys1 = Object.keys(a1.dependencies);
    const keys2 = Object.keys(a2.dependencies);

    if (keys1.length !== keys2.length) {
        return false;
    }

    for (const k of keys1) {
        if (!Object.prototype.hasOwnProperty.call(a2.dependencies, k)) {
            return false;
        }
        if (a1.dependencies[k] !== a2.dependencies[k]) {
            return false;
        }
    }

    return true;
}

export function areProvablyEqual(drawing: Drawing, a: Artefact, b: Artefact): boolean {
    return areEqual(drawing, a, b, a.layerId) || areEqual(drawing, a, b, b.layerId);
}

export function mergeArtefacts(drawing: Drawing, a1: Artefact, a2: Artefact): Artefact {
    return drawing.validatedMutation(() => {
        if (!drawing.getArtefacts().includes(a1) || !drawing.getArtefacts().includes(a2)) {
            throw new Error("Consistency Check Failed: Both artefacts must exist in the drawing to be merged.");
        }
        if (a1 === a2) {
            throw new Error("Consistency Check Failed: Cannot merge an artefact with itself.");
        }
        if (!areDependenciesEqual(a1, a2)) {
            throw new Error("Consistency Check Failed: Cannot merge artefacts with different dependencies or sorts.");
        }

        // Layer hierarchy check: any artefact depending on a1 must allow a2's layerId in its ancestors
        const allowedForA2Layer = a2.layerId;
        for (const art of drawing.getArtefacts()) {
            if (art === a1 || art === a2) continue;
            for (const depVal of Object.values(art.dependencies)) {
                if (depVal === a1) {
                    const artAllowed = drawing.getAncestors(art.layerId);
                    if (!artAllowed.has(allowedForA2Layer)) {
                        const a2LayerName = drawing.getLayer(allowedForA2Layer)?.name || allowedForA2Layer;
                        const artLayerName = drawing.getLayer(art.layerId)?.name || art.layerId;
                        throw new Error(`Consistency Check Failed: Merging would violate layer hierarchy. Artefact '${art.data.label || art.sortName}' (in layer '${artLayerName}') depends on this artefact, but target layer '${a2LayerName}' is not in its lower ancestor layers.`);
                    }
                }
            }
        }

        // Determine new label: concatenation of old labels separated by ", "
        const label1 = typeof a1.data.label === "string" ? a1.data.label.trim() : "";
        const label2 = typeof a2.data.label === "string" ? a2.data.label.trim() : "";

        let combinedLabel = "";
        if (label1 && label2) {
            combinedLabel = `${label1}, ${label2}`;
        } else if (label1) {
            combinedLabel = label1;
        } else if (label2) {
            combinedLabel = label2;
        }

        // Keep second artefact's datafields and set combined label
        if (combinedLabel) {
            a2.data.label = combinedLabel;
        } else {
            delete a2.data.label;
        }

        // Replace references to a1 with a2 in all artefacts
        for (const art of drawing.getArtefacts()) {
            if (art === a1) continue;

            for (const [depKey, depVal] of Object.entries(art.dependencies)) {
                if (depVal === a1) {
                    art.dependencies[depKey] = a2;
                }
            }

            if (art.sortName === "Equality") {
                const currentChildren = artefactChildren(art);

                const updatedChildren = currentChildren.map(c => c === a1 ? a2 : c);
                const uniqueChildren = Array.from(new Set(updatedChildren));

                if (art instanceof EqualityArtefact) {
                    art.setChildren(uniqueChildren);
                } else {
                    const newDeps: Record<string, Artefact> = {};
                    uniqueChildren.forEach((child, idx) => {
                        newDeps[`${idx}`] = child;
                    });
                    art.dependencies = newDeps;
                }
            }
        }

        // Clean up any equality artefacts that now have fewer than 2 distinct children
        drawing.replaceArtefacts(drawing.getArtefacts().filter(art => {
            if (art.sortName === "Equality") {
                const children = artefactChildren(art);
                return children.length >= 2;
            }
            return true;
        }));

        // Remove a1 from drawing
        drawing.replaceArtefacts(drawing.getArtefacts().filter(art => art !== a1));

        // Equalities referencing the merged artefact may now share a child
        consolidateEqualities(drawing);

        return a2;
    });
}
