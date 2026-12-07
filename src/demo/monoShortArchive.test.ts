import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { DrawingStore, SortStore, generateFirstOrderReverseRules } from '../index.svelte.ts';
import { registerDefaultSorts } from './buildDemo';

const MONO_SHORT = readFileSync(new URL('../../examples/mono-short.json', import.meta.url), 'utf8');

describe('examples/mono-short.json (default archive)', () => {
    it('loads AddMono as a reversible second-order rule', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        drawingStore.importDrawingsJSON(MONO_SHORT, sortStore);

        const addMono = drawingStore.getDrawing('AddMono');
        expect(addMono).toBeDefined();
        expect(addMono!.drawing.isRule).toBe(true);
        expect(drawingStore.checkIsFirstOrder(addMono!.drawing)).toBe(false);
        expect(addMono!.drawing.isReversible).toBe(true);
    });

    it("generates AddMono's reverse rule for its 'Premise' layer", () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        drawingStore.importDrawingsJSON(MONO_SHORT, sortStore);

        const addMono = drawingStore.getDrawing('AddMono')!.drawing;
        const results = generateFirstOrderReverseRules(addMono);
        expect(results.map(r => r.premiseName)).toEqual(['Premise']);
        expect(results[0].drawing.checkRuleConditions().isRule).toBe(true);
    });

    it('preserves isReversible through a JSON export/import round trip', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        drawingStore.importDrawingsJSON(MONO_SHORT, sortStore);

        const exported = drawingStore.exportDrawingsJSON(['AddMono']);

        const reimportedStore = new DrawingStore();
        reimportedStore.importDrawingsJSON(exported, sortStore);
        expect(reimportedStore.getDrawing('AddMono')!.drawing.isReversible).toBe(true);
    });
});
