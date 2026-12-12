import { inferSortFromRootLayer } from '../../core/sortFromDrawing';
import { ui, sortStore, drawingStore, getDrawing, pushToast } from './state.svelte.ts';

function normalizeLocalSortName(input: string): string {
    const name = input.trim();
    if (!name) throw new Error('Sort name cannot be empty.');
    if (name.includes('.')) throw new Error("Sort name cannot contain '.'.");
    if (name === 'Equality') throw new Error("'Equality' is a built-in sort.");
    return name;
}

export function createSortFromRootLayer(): void {
    const structureName = ui.selectedStructure;
    if (!structureName || !drawingStore.getStructure(structureName)) {
        pushToast('error', 'Select a structure before creating a sort.');
        return;
    }

    const input = prompt('Enter a name for the new sort:');
    if (input === null) return;

    try {
        const localName = normalizeLocalSortName(input);
        const structure = drawingStore.getStructure(structureName);
        if (!structure) {
            throw new Error(`Structure '${structureName}' was not found.`);
        }
        const existingSorts = structure.sorts ?? [];
        if (existingSorts.some(sort => sort.name === localName)) {
            throw new Error(`Sort '${localName}' already exists in structure '${structureName}'.`);
        }

        const inferred = inferSortFromRootLayer(getDrawing(), sortStore);
        const nextStructure = {
            ...structure,
            sorts: [
                ...existingSorts.map(sort => ({ ...sort })),
                {
                    name: localName,
                    deps: inferred.dependencies,
                    data: {},
                    ...(inferred.equations.length > 0 ? { equations: inferred.equations } : {})
                }
            ]
        };

        drawingStore.setStructure(nextStructure, sortStore);
        pushToast('info', `Created sort '${localName}' in structure '${structureName}'.`);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}
