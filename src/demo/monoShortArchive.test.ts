import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { DrawingStore, SortStore, generateFirstOrderReverseRules } from '../index.svelte.ts';
import { loadHrxArchive } from '../hrx/load';
import { exportHrx } from '../hrx/export';
import { registerDefaultSorts } from './buildDemo';

const MONO_SHORT = readFileSync(new URL('../../examples/mono-short.hrx', import.meta.url), 'utf8');
const CAT = readFileSync(new URL('../../examples/cat.hrx', import.meta.url), 'utf8');

describe('examples/mono-short.hrx (default archive)', () => {
    it('loads AddMono as a reversible second-order rule', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        loadHrxArchive(MONO_SHORT, sortStore, drawingStore);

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
        loadHrxArchive(MONO_SHORT, sortStore, drawingStore);

        const addMono = drawingStore.getDrawing('AddMono')!.drawing;
        const results = generateFirstOrderReverseRules(addMono);
        expect(results.map(r => r.premiseName)).toEqual(['Premise']);
        expect(results[0].drawing.checkRuleConditions().isRule).toBe(true);
    });

    it('makes AddMono available in the category structure from examples/cat.hrx', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        loadHrxArchive(MONO_SHORT, sortStore, drawingStore);
        loadHrxArchive(CAT, sortStore, drawingStore);

        expect([...drawingStore.getStructureRuleNames('category', sortStore)].sort()).toEqual([
            'category.AddMono',
            'category.Assoc',
            'category.Comp',
            'category.MonoComp'
        ]);
        expect([...drawingStore.getStructureSortNames('category', sortStore)].sort()).toEqual([
            'Equality',
            'category.Edge',
            'category.Triangle',
            'category.Vertex',
            'category.isMono'
        ]);
    });

    it('makes vertical.AddMono and horizontal.AddMono available in doublecategory from examples/cat.hrx', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        loadHrxArchive(MONO_SHORT, sortStore, drawingStore);
        loadHrxArchive(CAT, sortStore, drawingStore);

        expect([...drawingStore.getStructureRuleNames('doublecategory', sortStore)].sort()).toEqual([
            'doublecategory.horizontal.AddMono',
            'doublecategory.horizontal.Assoc',
            'doublecategory.horizontal.Comp',
            'doublecategory.horizontal.MonoComp',
            'doublecategory.vertical.AddMono',
            'doublecategory.vertical.Assoc',
            'doublecategory.vertical.Comp',
            'doublecategory.vertical.MonoComp'
        ]);
        expect([...drawingStore.getStructureSortNames('doublecategory', sortStore)].sort()).toEqual([
            'Equality',
            'doublecategory.Vertex',
            'doublecategory.horizontal.Edge',
            'doublecategory.horizontal.Triangle',
            'doublecategory.horizontal.isMono',
            'doublecategory.vertical.Edge',
            'doublecategory.vertical.Triangle',
            'doublecategory.vertical.isMono'
        ]);
    });

    it('preserves isReversible through an HRX export/import round trip', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        loadHrxArchive(MONO_SHORT, sortStore, drawingStore);

        const exported = exportHrx(['category.AddMono'], sortStore, drawingStore);

        const reimportedSorts = new SortStore();
        const reimportedStore = new DrawingStore();
        loadHrxArchive(exported, reimportedSorts, reimportedStore);
        expect(reimportedStore.getDrawing('AddMono')!.drawing.isReversible).toBe(true);
    });
});
