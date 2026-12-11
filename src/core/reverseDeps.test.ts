import { describe, it, expect } from 'vitest';
import type { Artefact, Drawing } from '../index.svelte.ts';
import { Drawing as CoreDrawing, materializeStructures } from '../index.svelte.ts';
import { makeDrawing, makeVertex, makeEdge, newSortStore } from '../test-support/helpers';

function resolvedWithReverseInfo(drawing: Drawing, artefact: Artefact): Record<string, any> {
    return artefact.getResolvedData(undefined, drawing.buildReverseDependencyInfo());
}

describe('reverse dependency fields', () => {
    it('injects isMono = true on an edge with a visible isMono artefact', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e = makeEdge(drawing, 'e', v0, v1);
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'root');

        expect(resolvedWithReverseInfo(drawing, e).isMono).toBe(true);
    });

    it('injects isMono = false on an edge without isMono', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e = makeEdge(drawing, 'e', v0, v1);

        expect(resolvedWithReverseInfo(drawing, e).isMono).toBe(false);
    });

    it('two isMono artefacts still yield true', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e = makeEdge(drawing, 'e', v0, v1);
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'root');
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'root');

        expect(resolvedWithReverseInfo(drawing, e).isMono).toBe(true);
    });

    it('an isMono in a hidden layer does not count', () => {
        const drawing = makeDrawing();
        drawing.addLayer('hidden', 'Hidden', 'root');
        drawing.getLayer('hidden')!.visible = false;
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e = makeEdge(drawing, 'e', v0, v1);
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'hidden');

        expect(resolvedWithReverseInfo(drawing, e).isMono).toBe(false);
    });

    it('an isMono under a hidden ancestor layer does not count', () => {
        const drawing = makeDrawing();
        drawing.addLayer('parent', 'Parent', 'root');
        drawing.addLayer('child', 'Child', 'parent');
        drawing.getLayer('parent')!.visible = false;
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e = makeEdge(drawing, 'e', v0, v1);
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'child');

        expect(resolvedWithReverseInfo(drawing, e).isMono).toBe(false);
    });

    it('only an isMono on the same edge counts, not one on another edge', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const e0 = makeEdge(drawing, 'e0', v0, v1);
        const e1 = makeEdge(drawing, 'e1', v1, v2);
        drawing.newArtefact('category.isMono', { arrow: e1 }, {}, 'root');

        expect(resolvedWithReverseInfo(drawing, e0).isMono).toBe(false);
        expect(resolvedWithReverseInfo(drawing, e1).isMono).toBe(true);
    });

    it('injects isMono on doublecategory substructure edges (vertical/horizontal)', () => {
        const sortStore = newSortStore();
        materializeStructures([
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    { name: 'Edge', data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, deps: { source: 'Vertex', target: 'Vertex' } },
                    { name: 'isMono', data: {}, deps: { arrow: 'Edge' } }
                ]
            },
            {
                name: 'doublecategory',
                sorts: [{ name: 'Vertex', copyOf: 'category.Vertex' }],
                substructures: {
                    vertical: { structure: 'category', remap: { Vertex: 'Vertex' } },
                    horizontal: { structure: 'category', remap: { Vertex: 'Vertex' } }
                }
            }
        ], sortStore);

        const drawing = new CoreDrawing(sortStore);
        const v0 = drawing.newArtefact('doublecategory.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = drawing.newArtefact('doublecategory.Vertex', {}, { position: [1, 0], label: 'v1' }, 'root');
        const vEdge = drawing.newArtefact('doublecategory.vertical.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 've' }, 'root');
        const hEdge = drawing.newArtefact('doublecategory.horizontal.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'he' }, 'root');

        // Before adding isMono markers, both read false.
        expect(resolvedWithReverseInfo(drawing, vEdge).isMono).toBe(false);
        expect(resolvedWithReverseInfo(drawing, hEdge).isMono).toBe(false);

        drawing.newArtefact('doublecategory.vertical.isMono', { arrow: vEdge }, {}, 'root');
        drawing.newArtefact('doublecategory.horizontal.isMono', { arrow: hEdge }, {}, 'root');

        expect(resolvedWithReverseInfo(drawing, vEdge).isMono).toBe(true);
        expect(resolvedWithReverseInfo(drawing, hEdge).isMono).toBe(true);
    });

    it('does not overwrite existing data or dependency keys', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e = drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 4, bend: 3, label: 'e' }, 'root');
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'root');

        const resolved = resolvedWithReverseInfo(drawing, e);
        expect(resolved.width).toBe(4);
        expect(resolved.bend).toBe(3);
        expect(resolved.source).toBeDefined();
        expect(resolved.target).toBeDefined();
        expect(resolved.isMono).toBe(true);
    });
});
