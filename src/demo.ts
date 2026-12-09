import { registerDefaultSorts } from './demo/buildDemo';
import { sortStore, drawingStore } from './ui/store.svelte.ts';
import monoShortHrx from '../examples/mono-short.hrx?raw';
import { loadHrxArchive } from './hrx/load';

const globalScope = globalThis as unknown as { sortStore: typeof sortStore };
globalScope.sortStore = sortStore;

registerDefaultSorts(sortStore, drawingStore);

function loadInitialDrawings(): string {
    try {
        const result = loadHrxArchive(monoShortHrx, sortStore, drawingStore);
        return result.drawings[0]?.name ?? '';
    } catch (err) {
        console.error('Failed to load examples/mono-short.hrx:', err);
        return '';
    }
}

export const initialDrawingName = loadInitialDrawings();
