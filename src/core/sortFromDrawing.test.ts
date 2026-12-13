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

    it('infers a non-leaf equation when top-level artefacts share an intermediate structured dependency (Assoc-like)', () => {
        const sortStore = makeCategoryStore();
        // Two top-level triangle-like artefacts sharing one edge artefact.
        // Use a simple structure: top deps are edges? no, need non-leaf shared node.
        // Build: Node sort with no deps, Edge depends on Node endpoints, Triangle depends on 3 Edges.
        // Then two Triangle artefacts share an Edge node => non-leaf shared path.
        sortStore.newSort('category.Triangle', { e1: 'category.Edge', e2: 'category.Edge', e3: 'category.Edge' }, {}, () => null);
        const drawing = new Drawing(sortStore);
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v3' }, 'root');
        const shared = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, label: 'shared' }, 'root');
        const eLeft = drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, label: 'eLeft' }, 'root');
        const eOuter1 = drawing.newArtefact('category.Edge', { source: v0, target: v2 }, { width: 2, label: 'eOuter1' }, 'root');
        const eRight = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { width: 2, label: 'eRight' }, 'root');
        const eOuter2 = drawing.newArtefact('category.Edge', { source: v1, target: v3 }, { width: 2, label: 'eOuter2' }, 'root');

        // t1 uses shared as e2, t2 uses shared as e1 (shared intermediate edge node)
        drawing.newArtefact('category.Triangle', { e1: eLeft, e2: shared, e3: eOuter1 }, { label: 't1' }, 'root');
        drawing.newArtefact('category.Triangle', { e1: shared, e2: eRight, e3: eOuter2 }, { label: 't2' }, 'root');

        const inferred = inferSortFromRootLayer(drawing, sortStore);
        expect(inferred.dependencies).toEqual({
            t1: 'category.Triangle',
            t2: 'category.Triangle'
        });
        // Shared non-leaf edge artefact should produce a non-leaf equation.
        expect(inferred.equations).toContain('t1.e2 = t2.e1');
        // No redundant descendant equations implied by the non-leaf one.
        expect(inferred.equations).not.toContain('t1.e2.source = t2.e1.source');
        expect(inferred.equations).not.toContain('t1.e2.target = t2.e1.target');
    });

    it('omits equations already enforced by dependency sort equations (Assoc)', () => {
        const sortStore = makeCategoryStore();
        sortStore.newSort(
            'category.Triangle',
            { '1': 'category.Edge', '2': 'category.Edge', o: 'category.Edge' },
            {},
            () => null,
            undefined,
            ['1.source = o.source', '1.target = 2.source', '2.target = o.target']
        );

        const drawing = new Drawing(sortStore);
        const a = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        const b = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'b' }, 'root');
        const c = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'c' }, 'root');
        const d = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'd' }, 'root');

        const edge = (source: typeof a, target: typeof a) =>
            drawing.newArtefact('category.Edge', { source, target }, { width: 2 }, 'root');

        const f = edge(a, b);
        const g = edge(b, c);
        const h = edge(c, d);
        const fg = edge(a, c);
        const gh = edge(b, d);
        // The two composite arrows have the same endpoints but are distinct
        // artefacts in the drawing.
        const fgh1 = edge(a, d);
        const fgh2 = edge(a, d);

        const triangle = (one: typeof f, two: typeof f, o: typeof f) =>
            drawing.newArtefact('category.Triangle', { '1': one, '2': two, o }, {}, 'root');

        triangle(f, g, fg);
        triangle(fg, h, fgh1);
        triangle(g, h, gh);
        triangle(f, gh, fgh2);

        const inferred = inferSortFromRootLayer(drawing, sortStore);

        expect(inferred.dependencies).toEqual({
            triangle: 'category.Triangle',
            triangle_2: 'category.Triangle',
            triangle_3: 'category.Triangle',
            triangle_4: 'category.Triangle'
        });
        expect(inferred.equations).toEqual([
            'triangle_2.1 = triangle.o',
            'triangle_2.2 = triangle_3.2',
            'triangle_3.1 = triangle.2',
            'triangle_3.o = triangle_4.2',
            'triangle_4.1 = triangle.1'
        ]);
    });
});
