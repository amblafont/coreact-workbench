import { sortStore, drawingStore } from './ui/store.svelte.ts';
import defaultHrx from '../examples/default.hrx?raw';
import { loadHrxArchive } from './hrx/load';

const globalScope = globalThis as unknown as { sortStore: typeof sortStore };
globalScope.sortStore = sortStore;

function loadInitialDrawings(): string {
    try {
        const result = loadHrxArchive(defaultHrx, sortStore, drawingStore);
        return result.drawings[0]?.name ?? '';
    } catch (err) {
        console.error('Failed to load examples/default.hrx:', err);
        return '';
    }
}

export const initialDrawingName = loadInitialDrawings();
