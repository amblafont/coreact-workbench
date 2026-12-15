import { describe, it, expect } from 'vitest';
import { getFirstOrderStatementChildLayer, type Drawing, type Layer } from '../index.svelte.ts';
import { makeDrawing, makeVertex, makeEdge } from '../test-support/helpers';

function childIdOf(child: Layer | null): string | null {
    return child ? child.id : null;
}

function buildProvableStatement(): Drawing {
    const host = makeDrawing();
    const a = makeVertex(host, 'a');
    const b = makeVertex(host, 'b');
    makeEdge(host, 'g', a, b);
    host.addLayer('child', 'Child Layer', 'root');
    makeEdge(host, 'c', a, b, 'child');
    return host;
}

describe('getFirstOrderStatementChildLayer', () => {
    it('returns the child layer for a root plus exactly one child', () => {
        const host = buildProvableStatement();
        expect(childIdOf(getFirstOrderStatementChildLayer(host))).toBe('child');
    });

    it('returns null when the drawing has only a root layer', () => {
        expect(getFirstOrderStatementChildLayer(makeDrawing())).toBeNull();
    });

    it('returns null when the child has a child of its own (three layers)', () => {
        const host = makeDrawing();
        host.addLayer('child', 'Child Layer', 'root');
        host.addLayer('grandchild', 'Grandchild Layer', 'child');
        expect(getFirstOrderStatementChildLayer(host)).toBeNull();
    });

    it('returns null when the root has two children', () => {
        const host = makeDrawing();
        host.addLayer('child1', 'Child 1', 'root');
        host.addLayer('child2', 'Child 2', 'root');
        expect(getFirstOrderStatementChildLayer(host)).toBeNull();
    });
});
