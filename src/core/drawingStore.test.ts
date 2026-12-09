import { describe, expect, it } from 'vitest';
import { Drawing, DrawingStore, SortStore } from '../index.svelte.ts';

function emptyDrawingJSON(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        name: 'Test',
        layers: [{ id: 'root', name: 'Root', parentId: null, color: '#000', colorEnabled: false, visible: true }],
        artefacts: [],
        isRule: false,
        isFirstOrder: false,
        isReversible: false,
        ...overrides
    };
}

describe('DrawingStore structure attachment', () => {
    it('requires a non-empty structure name when adding a drawing', () => {
        const store = new DrawingStore();
        const sortStore = new SortStore();

        expect(() => store.addDrawing('NoStructure', new Drawing(sortStore), undefined as unknown as string))
            .toThrow(/not attached to an algebraic structure/);
        expect(() => store.addDrawing('BlankStructure', new Drawing(sortStore), '   '))
            .toThrow(/not attached to an algebraic structure/);
        expect(store.getDrawing('NoStructure')).toBeUndefined();
        expect(store.getDrawing('BlankStructure')).toBeUndefined();
    });

    it('exposes the attached structure through stored entries', () => {
        const store = new DrawingStore();
        const sortStore = new SortStore();

        store.addDrawing('Attached', new Drawing(sortStore), 'category');
        expect(store.getDrawing('Attached')!.structureName).toBe('category');
        expect(store.getAllDrawings().map(entry => entry.structureName)).toEqual(['category']);
    });

    it('rejects imported drawings that carry no structure', () => {
        const store = new DrawingStore();
        const sortStore = new SortStore();

        expect(() => store.inspectDrawingImport(emptyDrawingJSON(), sortStore))
            .toThrow(/not attached to an algebraic structure/);
        expect(store.getDrawing('Test')).toBeUndefined();
    });

    it('inspects drawings that declare their structure', () => {
        const store = new DrawingStore();
        const sortStore = new SortStore();

        const result = store.inspectDrawingImport(
            emptyDrawingJSON({ structureName: 'category' }),
            sortStore
        );
        expect(result.requestedName).toBe('Test');
        expect(result.built.structureName).toBe('category');
    });

    it('includes the structure name when exporting drawings', () => {
        const store = new DrawingStore();
        const sortStore = new SortStore();

        store.addDrawing('Attached', new Drawing(sortStore), 'category');
        const single = JSON.parse(store.exportDrawingJSON('Attached'));
        expect(single.structureName).toBe('category');

        const many = JSON.parse(store.exportDrawingsJSON(['Attached']));
        expect(many.drawings[0].structureName).toBe('category');
    });

    it('preserves the structure name across snapshots and restores', () => {
        const store = new DrawingStore();
        const sortStore = new SortStore();

        store.addDrawing('Attached', new Drawing(sortStore), 'category');
        const snapshot = store.snapshotDrawings();
        expect(snapshot[0].structureName).toBe('category');

        store.deleteDrawing('Attached');
        store.restoreDrawingsSnapshot(snapshot, sortStore);
        expect(store.getDrawing('Attached')!.structureName).toBe('category');

        const broken = snapshot.map(entry => ({ ...entry, structureName: undefined as unknown as string }));
        expect(() => store.restoreDrawingsSnapshot(broken, sortStore))
            .toThrow(/not attached to an algebraic structure/);
    });
});
