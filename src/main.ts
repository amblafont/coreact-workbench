import { mount } from 'svelte';
import { sortStore, drawingStore, setActiveDrawing } from './ui/store.svelte.ts';
import defaultHrx from '../examples/default.hrx?raw';
import { loadHrxArchive } from './hrx/load';
import App from './ui/App.svelte';
import './ui/app.css';

// Expose sortStore for debugging in the browser console
const globalScope = globalThis as unknown as { sortStore: typeof sortStore };
globalScope.sortStore = sortStore;

// Open the first drawing from examples/default.hrx so the canvas starts with its content.
try {
    const result = loadHrxArchive(defaultHrx, sortStore, drawingStore);
    const initialDrawingName = result.drawings[0]?.name;
    if (initialDrawingName) {
        setActiveDrawing(initialDrawingName);
    }
} catch (err) {
    console.error('Failed to load examples/default.hrx:', err);
}

mount(App, { target: document.body });