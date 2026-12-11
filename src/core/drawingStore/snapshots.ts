import type { SortStore } from '../sorts';
import type { Drawing } from '../drawing.svelte.ts';
import type { DrawingStoreState } from './state';
import { requireStructureName } from './state';
import { getAllDrawings, getAllNames } from './registry';
import { deleteDrawing } from './ordering';
import { drawingToSavedDrawing, hydrateDrawing } from './serialization';
import type { DrawingStoreSnapshotEntry } from './types';

/** Serialize every drawing-store entry, including its tree metadata. */
export function snapshotDrawings(state: DrawingStoreState): DrawingStoreSnapshotEntry[] {
    return getAllDrawings(state).map(entry => ({
        name: entry.name,
        saved: drawingToSavedDrawing(entry.name, entry.drawing),
        parentName: entry.parentName,
        structureName: entry.structureName,
        proved: entry.proved
    }));
}

/**
 * Rewind the store to a snapshot taken by `snapshotDrawings`. Existing
 * drawings are updated in place so live references stay valid, drawings
 * created after the snapshot are removed, and the original order is
 * restored.
 */
export function restoreDrawingsSnapshot(
    state: DrawingStoreState,
    entries: DrawingStoreSnapshotEntry[],
    sortStore: SortStore
): void {
    const keep = new Set(entries.map(entry => entry.name));
    for (const name of getAllNames(state)) {
        if (!keep.has(name)) {
            deleteDrawing(state, name);
        }
    }

    const ordered = new Map<string, Drawing>();
    for (const entry of entries) {
        const rebuilt = hydrateDrawing(entry.saved, sortStore);
        const live = state.drawings.get(entry.name);
        if (live) {
            live.adoptStateFrom(rebuilt);
            ordered.set(entry.name, live);
        } else {
            ordered.set(entry.name, rebuilt);
        }
        state.meta.delete(entry.name);
        if (entry.parentName) {
            state.meta.set(entry.name, { parentName: entry.parentName });
        }
        state.drawingStructures.set(
            entry.name,
            requireStructureName(entry.structureName, entry.name)
        );
        if (entry.proved) {
            state.proved.set(entry.name, true);
        } else {
            state.proved.delete(entry.name);
        }
    }

    // Rebuild the map so the drawings panel sees the snapshot order again.
    state.drawings.clear();
    for (const [name, live] of ordered) {
        state.drawings.set(name, live);
    }
}
