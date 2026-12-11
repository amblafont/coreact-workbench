import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { Drawing } from '../drawing.svelte.ts';
import type { StructureDefinition } from '../structures/types';
import type { DrawingStoreEntry } from './types';

/**
 * The reactive state owned by a `DrawingStore`. Kept in one object so the
 * extracted feature modules can receive exactly the slice they operate on
 * without moving the `SvelteMap`/`SvelteSet` runes out of the reactive owner.
 */
export interface DrawingStoreState {
    drawings: SvelteMap<string, Drawing>;
    meta: SvelteMap<string, { parentName?: string }>;
    proved: SvelteMap<string, boolean>;
    structures: SvelteMap<string, StructureDefinition>;
    drawingStructures: SvelteMap<string, string>;
    additionalAssumptions: SvelteSet<string>;
}

export function createDrawingStoreState(): DrawingStoreState {
    return {
        drawings: new SvelteMap<string, Drawing>(),
        meta: new SvelteMap<string, { parentName?: string }>(),
        proved: new SvelteMap<string, boolean>(),
        structures: new SvelteMap<string, StructureDefinition>(),
        drawingStructures: new SvelteMap<string, string>(),
        additionalAssumptions: new SvelteSet<string>()
    };
}

export function firstOrderFromLayers(layers: Array<{ id: string; parentId: string | null }>): boolean {
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return false;
    }
    const root = rootLayers[0];
    const rootChildren = layers.filter(l => l.parentId === root.id);
    return rootChildren.length === 1;
}

export function requireStructureName(structureName: string | undefined, drawingName: string): string {
    const trimmed = (structureName ?? '').trim();
    if (!trimmed) {
        throw new Error(`Consistency Check Failed: Drawing '${drawingName}' is not attached to an algebraic structure.`);
    }
    return trimmed;
}

/** Build a store entry from the reactive maps, resolving the structure name. */
export function entryFor(state: DrawingStoreState, name: string): DrawingStoreEntry {
    const drawing = state.drawings.get(name)!;
    const sName = requireStructureName(state.drawingStructures.get(name), name);
    const localName = sName && name.startsWith(`${sName}.`) ? name.slice(sName.length + 1) : name;
    return {
        name,
        drawing,
        structureName: sName,
        localName,
        parentName: state.meta.get(name)?.parentName,
        proved: !!state.proved.get(name)
    };
}
