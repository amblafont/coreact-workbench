import { describe, it, expect } from 'vitest';
import { Drawing, SortStore } from '../index.svelte.ts';
import { inferSortFromRootLayer } from './sortFromDrawing';

function makeCategoryStore(): SortStore {
    const store = new SortStore();
    store.newSort('category.Vertex', {}, { position: 'position' }, () => null);
    store.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number' }, () => null);
    return store;
}

describe('inferSortFromRootLayer', () => {
    it('uses top-level root artefacts as dependencies and infers triangle equations', () => {
        const sortStore = makeCategoryStore();
        const drawing = new Drawing(sortStore);
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, label: 'e1' }, 'root');
        drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, label: 'e2' }, 'root');
        drawing.newArtefact('category.Edge', { source: v0, target: v2 }, { width: 2, label: 'e3' }, 'root');

        const inferred = inferSortFromRootLayer(drawing, sortStore);

        expect(inferred.dependencies).toEqual({
            e1: 'category.Edge',
            e2: 'category.Edge',
            e3: 'category.Edge'
        });
        expect(inferred.equations).toEqual([
            'e1.source = e3.source',
            'e1.target = e2.source',
            'e2.target = e3.target'
        ]);
    });

    it('ignores non-root artefacts and uses root equality artefacts as extra equations', () => {
        const sortStore = makeCategoryStore();
        const drawing = new Drawing(sortStore);
        const root = drawing.getAllLayers().find(l => l.parentId === null)!;
        const child = drawing.addLayer('child', 'Child', root.id);

        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, root.id);
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, root.id);
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v2' }, root.id);
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v3' }, root.id);
        drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, label: 'e1' }, root.id);
        drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { width: 2, label: 'e2' }, root.id);
        // equality in root says v1 == v2 (reachable as e1.target and e2.source)
        drawing.newEqualityArtefact([v1, v2], root.id, {});

        // non-root artefact must be ignored
        drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'hidden' }, child.id);

        const inferred = inferSortFromRootLayer(drawing, sortStore);
        expect(inferred.dependencies).toEqual({
            e1: 'category.Edge',
            e2: 'category.Edge'
        });
        expect(inferred.equations).toEqual(['e1.target = e2.source']);
    });
});
