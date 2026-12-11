import type { Drawing } from '../drawing.svelte.ts';
import {
    Layer,
    Artefact,
    EqualityArtefact,
    artefactChildren
} from '../artefact.svelte.ts';
import {
    newEqualityArtefact,
    consolidateEqualities
} from './equality';
import { newArtefact } from './mutation';
import {
    validateEqualityDependencies,
    validateDrawingEquations
} from './validation';

export function addLayer(
    drawing: Drawing,
    id: string,
    name: string,
    parentId: string | null = null,
    color: string = "#3498db",
    colorEnabled: boolean = false,
    visible: boolean = true
): Layer {
    const layers = drawing.getLayersMap();
    if (layers.has(id)) {
        throw new Error(`Layer with id '${id}' already exists.`);
    }
    if (parentId !== null && !layers.has(parentId)) {
        throw new Error(`Parent layer '${parentId}' does not exist.`);
    }
    const layer = new Layer(id, name, parentId, color, colorEnabled, visible);
    layers.set(id, layer);
    return layer;
}

export function isLayerVisible(drawing: Drawing, layerId: string): boolean {
    let current: string | null = layerId;
    while (current && drawing.getLayersMap().has(current)) {
        const layer: Layer = drawing.getLayer(current)!;
        if (!layer.visible) {
            return false;
        }
        current = layer.parentId;
    }
    return true;
}

export function getLayer(drawing: Drawing, id: string): Layer | undefined {
    return drawing.getLayersMap().get(id);
}

export function getAllLayers(drawing: Drawing): Layer[] {
    return Array.from(drawing.getLayersMap().values());
}

export function setFocusedLayer(drawing: Drawing, id: string | null): void {
    if (id !== null && !drawing.getLayersMap().has(id)) {
        throw new Error(`Layer '${id}' does not exist.`);
    }
    drawing.setFocusedLayerId(id);
}

export function getAncestors(drawing: Drawing, layerId: string): Set<string> {
    const ancestors = new Set<string>();
    let current: string | null = layerId;
    while (current && drawing.getLayersMap().has(current)) {
        ancestors.add(current);
        const layer: Layer = drawing.getLayer(current)!;
        current = layer.parentId;
    }
    return ancestors;
}

export function getLayerDepth(drawing: Drawing, layerId: string): number {
    let depth = 0;
    let current: string | null = layerId;
    const visited = new Set<string>();
    while (current && drawing.getLayersMap().has(current) && !visited.has(current)) {
        visited.add(current);
        depth++;
        const layer: Layer = drawing.getLayer(current)!;
        current = layer.parentId;
    }
    return depth;
}

export function getBestLayerForDependencies(drawing: Drawing, depLayerIds: string[]): string | null {
    if (depLayerIds.length === 0) return null;
    let bestId = depLayerIds[0];
    let bestDepth = getLayerDepth(drawing, bestId);
    for (let i = 1; i < depLayerIds.length; i++) {
        const depth = getLayerDepth(drawing, depLayerIds[i]);
        if (depth > bestDepth) {
            bestDepth = depth;
            bestId = depLayerIds[i];
        }
    }
    const allowed = getAncestors(drawing, bestId);
    for (const id of depLayerIds) {
        if (!allowed.has(id)) return null;
    }
    return bestId;
}

export function getDescendants(drawing: Drawing, layerId: string): Set<string> {
    const descendants = new Set<string>();
    descendants.add(layerId);

    let addedNew = true;
    while (addedNew) {
        addedNew = false;
        for (const layer of drawing.getLayersMap().values()) {
            if (layer.parentId && descendants.has(layer.parentId) && !descendants.has(layer.id)) {
                descendants.add(layer.id);
                addedNew = true;
            }
        }
    }
    return descendants;
}

export function removeLayer(drawing: Drawing, layerId: string): void {
    if (!drawing.getLayersMap().has(layerId)) return;

    const descendants = getDescendants(drawing, layerId);

    // Remove all artefacts in any of these layers
    drawing.replaceArtefacts(drawing.getArtefacts().filter(art => !descendants.has(art.layerId)));

    // Remove the layers
    for (const id of descendants) {
        drawing.getLayersMap().delete(id);
    }

    const focusedLayerId = drawing.getFocusedLayerId();
    if (focusedLayerId && descendants.has(focusedLayerId)) {
        drawing.setFocusedLayerId(null);
    }

    // If all layers were deleted, re-create default root layer
    if (drawing.getLayersMap().size === 0) {
        addLayer(drawing, "root", "Root Layer", null, "#3498db", false);
    }
}

// Deep-copy a layer together with all of its descendants (see
// getDescendants) as a sibling of the original: the new subtree mirrors the
// shape, colours and visibility of the source and has the same ancestor
// chain, so every copied artefact still satisfies the layer rules that its
// original satisfied.
//
// Artefacts are copied structurally rather than as "provably equal"
// duplicates: dependencies that stay inside the subtree are remapped to the
// copies, dependencies reaching outside keep pointing at the originals.
// Nothing outside the subtree can depend on a subtree artefact, because a
// dependency may only target the artefact's own layer or an ancestor, so the
// subtree is already the full reverse-dependency closure.
export function duplicateLayerSubtree(drawing: Drawing, layerId: string, name?: string): Layer {
    const original = drawing.getLayer(layerId);
    if (!original) {
        throw new Error(`Consistency Check Failed: Layer '${layerId}' does not exist.`);
    }

    const subtree = getDescendants(drawing, layerId);
    const idMap = new Map<string, string>();
    let newRoot: Layer | null = null;

    for (const layer of getLayersTopological(drawing)) {
        if (!subtree.has(layer.id)) continue;
        const isCopyRoot = layer.id === layerId;
        const newId = drawing.mintLayerId();
        idMap.set(layer.id, newId);
        const copy = addLayer(
            drawing,
            newId,
            isCopyRoot ? (name ?? `${original.name} (copy)`) : `${layer.name} (copy)`,
            // Descendant parents are always in the subtree and already
            // mapped (topological order); the copy root keeps the original's.
            layer.parentId === null ? null : (idMap.get(layer.parentId) ?? layer.parentId),
            layer.color,
            layer.colorEnabled,
            layer.visible
        );
        if (isCopyRoot) newRoot = copy;
    }

    // Copy artefacts parents-first so that a copy's remapped dependencies
    // are themselves copies by the time they are needed.
    const copies = new Map<Artefact, Artefact>();
    let pending = drawing.getArtefacts().filter(art => subtree.has(art.layerId));
    while (pending.length > 0) {
        const nextIndex = pending.findIndex(art =>
            Object.values(art.dependencies)
                .every(dep => !subtree.has(dep.layerId) || copies.has(dep))
        );
        if (nextIndex === -1) {
            throw new Error(`Consistency Check Failed: Cyclic dependencies among the artefacts of layer '${original.name}'.`);
        }
        const [art] = pending.splice(nextIndex, 1);

        const dependencies: Record<string, Artefact> = {};
        for (const [depKey, dep] of Object.entries(art.dependencies)) {
            dependencies[depKey] = copies.get(dep) ?? dep;
        }
        const data = JSON.parse(JSON.stringify(art.data));
        const targetLayerId = idMap.get(art.layerId)!;

        copies.set(
            art,
            (art.sortName === "Equality" || art instanceof EqualityArtefact)
                ? newEqualityArtefact(drawing, Object.values(dependencies), targetLayerId, data)
                : newArtefact(drawing, art.sortName, dependencies, data, targetLayerId)
        );
    }

    return newRoot!;
}

// Move `artefact` to `targetLayerId`, relocating any artefacts whose layer
// would otherwise violate the layer hierarchy. Dependencies that would no
// longer be at or above the target layer, and dependents that would no
// longer be at or below it, are moved to the target layer as well. The
// relocation is iterated to a fixed point so transitive conflicts are
// resolved too.
//
// Returns the additional artefacts whose layer changed (excluding
// `artefact` itself, and excluding equalities merged away), in drawing
// order. A move that is already consistent returns an empty list.
export function setArtefactLayer(drawing: Drawing, artefact: Artefact, targetLayerId: string): Artefact[] {
    if (!drawing.getLayersMap().has(targetLayerId)) {
        throw new Error(`Layer '${targetLayerId}' does not exist.`);
    }
    if (artefact.layerId === targetLayerId) {
        return [];
    }

    const moved = collectLayerRelocation(drawing, artefact, targetLayerId);

    // Apply the relocation provisionally so equality validation sees the
    // final layer assignment. Roll back if an equality cannot live there.
    const previousLayers = new Map<Artefact, string>();
    for (const art of moved) {
        previousLayers.set(art, art.layerId);
        art.layerId = targetLayerId;
    }

    try {
        for (const art of moved) {
            if (art.sortName === "Equality") {
                validateEqualityDependencies(drawing, artefactChildren(art), targetLayerId);
            }
        }
        validateDrawingEquations(drawing);
    } catch (err) {
        for (const [art, layerId] of previousLayers) {
            art.layerId = layerId;
        }
        throw err;
    }

    // Merge equalities that now share children on the target layer, keeping
    // the moved ones alive where possible.
    const movedEqualities = new Set(moved.filter(art => art.sortName === "Equality"));
    consolidateEqualities(drawing, targetLayerId, movedEqualities);

    return moved.filter(art =>
        art !== artefact && drawing.getArtefacts().includes(art)
    );
}

// The set of artefacts that must join `artefact` on `targetLayerId` so that
// every dependency sits in the target layer or one of its ancestors, and
// every dependent sits in the target layer or one of its descendants.
function collectLayerRelocation(drawing: Drawing, artefact: Artefact, targetLayerId: string): Artefact[] {
    const allowedAncestors = getAncestors(drawing, targetLayerId);
    const allowedDescendants = getDescendants(drawing, targetLayerId);

    const dependents = new Map<Artefact, Artefact[]>();
    for (const art of drawing.getArtefacts()) {
        for (const dep of Object.values(art.dependencies)) {
            const list = dependents.get(dep);
            if (list) {
                list.push(art);
            } else {
                dependents.set(dep, [art]);
            }
        }
    }

    const moving = new Set<Artefact>([artefact]);
    const queue = [artefact];
    while (queue.length > 0) {
        const current = queue.shift()!;

        for (const dep of Object.values(current.dependencies)) {
            if (!allowedAncestors.has(dep.layerId) && !moving.has(dep)) {
                moving.add(dep);
                queue.push(dep);
            }
        }

        for (const dependent of dependents.get(current) ?? []) {
            if (!allowedDescendants.has(dependent.layerId) && !moving.has(dependent)) {
                moving.add(dependent);
                queue.push(dependent);
            }
        }
    }

    return drawing.getArtefacts().filter(art => moving.has(art));
}

export function getLayersTopological(drawing: Drawing): Layer[] {
    const result: Layer[] = [];
    const visited = new Set<string>();

    const visit = (layerId: string) => {
        if (visited.has(layerId)) return;
        const layer = drawing.getLayer(layerId);
        if (!layer) return;
        if (layer.parentId && drawing.getLayersMap().has(layer.parentId) && !visited.has(layer.parentId)) {
            visit(layer.parentId);
        }
        visited.add(layerId);
        result.push(layer);
    };

    for (const layerId of drawing.getLayersMap().keys()) {
        visit(layerId);
    }
    return result;
}
