import { describe, expect, it } from 'vitest';
import {
    DrawingStore,
    SortStore
} from '../index.svelte.ts';
import { parseHrx } from './codec';
import { buildComposableEdgesRule, buildSecondOrderRule } from '../test-support/helpers';
import { exportHrx } from './export';
import { loadHrxArchive } from './load';
import { PROOF_TRACE_VERSION } from '../proof_trace';

describe('deep algebraic structures and HRX format', () => {
    it('round-trips structure sorts, copyOf, and substructures with remapping', () => {
        const hrxContent = [
            '<===> structures.json',
            JSON.stringify([
                {
                    name: 'category',
                    sorts: [
                        { name: 'Vertex', data: { position: 'position' }, deps: {} },
                        {
                            name: 'Edge',
                            data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } },
                            deps: { source: 'Vertex', target: 'Vertex' }
                        }
                    ]
                },
                {
                    name: 'doublecategory',
                    sorts: [
                        { name: 'Vertex', copyOf: 'category.Vertex' }
                    ],
                    substructures: {
                        horizontal: { structure: 'category', remap: { 'Vertex': 'Vertex' } },
                        vertical: { structure: 'category', remap: { 'Vertex': 'Vertex' } }
                    }
                }
            ], null, 2),
            '<===> category/Vertex.js',
            'const g = context.append("g"); return g;',
            '<===> category/modules/geoHelper.js',
            'return { offset: 10 };',
            '<===> category/Edge.js',
            '//!Require geoHelper\nconst g = context.append("g"); return g;',
            '<===> category/drawings.json',
            JSON.stringify({
                drawings: [
                    {
                        name: 'Comp',
                        layers: [
                            { id: 'root', name: 'Root Layer', parentId: null, color: '#3498db', colorEnabled: false, visible: true },
                            { id: 'conclusion', name: 'Conclusion', parentId: 'root', color: '#2ecc71', colorEnabled: true, visible: true }
                        ],
                        artefacts: [
                            { id: 'v0', sortName: 'Vertex', layerId: 'root', dependencies: {}, data: { position: [0, 0] } },
                            { id: 'v1', sortName: 'Vertex', layerId: 'root', dependencies: {}, data: { position: [100, 0] } },
                            { id: 'v2', sortName: 'Vertex', layerId: 'root', dependencies: {}, data: { position: [200, 0] } },
                            { id: 'e1', sortName: 'Edge', layerId: 'root', dependencies: { source: 'v0', target: 'v1' }, data: { width: 2, bend: 0 } },
                            { id: 'e2', sortName: 'Edge', layerId: 'root', dependencies: { source: 'v1', target: 'v2' }, data: { width: 2, bend: 0 } },
                            { id: 'e3', sortName: 'Edge', layerId: 'conclusion', dependencies: { source: 'v0', target: 'v2' }, data: { width: 2, bend: 0 } }
                        ],
                        isRule: true,
                        isFirstOrder: true,
                        isReversible: false,
                        isAxiom: true
                    }
                ]
            }, null, 2)
        ].join('\n');

        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(hrxContent, sortStore, drawingStore);

        // Verify structure sorts materialized
        expect(sortStore.getSort('category.Vertex')).toBeDefined();
        expect(sortStore.getSort('category.Edge')).toBeDefined();
        expect(sortStore.getSort('doublecategory.Vertex')).toBeDefined();
        expect(sortStore.getSort('doublecategory.horizontal.Edge')).toBeDefined();
        expect(sortStore.getSort('doublecategory.vertical.Edge')).toBeDefined();

        // Dependencies of horizontal.Edge point to doublecategory.Vertex
        const hEdge = sortStore.getSort('doublecategory.horizontal.Edge')!;
        expect(hEdge.dependencies).toEqual({
            source: 'doublecategory.Vertex',
            target: 'doublecategory.Vertex'
        });

        // Module was registered under category/geoHelper
        expect(sortStore.getModuleSource('category/geoHelper')).toBeDefined();

        // Drawing Comp was loaded into category and marked as axiom
        const compEntry = drawingStore.getDrawing('category.Comp');
        expect(compEntry).toBeDefined();
        expect(compEntry!.drawing.isAxiom).toBe(true);

        // Available rules in doublecategory: horizontal.Comp and vertical.Comp
        const instances = drawingStore.getStructureRuleInstances('doublecategory', sortStore);
        expect(instances.has('doublecategory.horizontal.Comp')).toBe(true);
        expect(instances.has('doublecategory.vertical.Comp')).toBe(true);

        // Export round-trip
        const exported = exportHrx(['category.Comp'], sortStore, drawingStore);
        const parsed = parseHrx(exported).sections;

        expect(parsed.has('structures.json')).toBe(true);
        expect(parsed.has('category/drawings.json')).toBe(true);
        expect(parsed.has('category/Vertex.js')).toBe(true);
        expect(parsed.has('category/Edge.js')).toBe(true);
        expect(parsed.has('category/modules/geoHelper.js')).toBe(true);

        const exportedDrawings = JSON.parse(parsed.get('category/drawings.json')!);
        expect(exportedDrawings.drawings[0].name).toBe('Comp');
        expect(exportedDrawings.drawings[0].isAxiom).toBe(true);
    });

    it('deduces rules from axioms, additional assumptions, and definitions in proof mode', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();

        drawingStore.setStructure({
            name: 'myStruct',
            sorts: [
                { name: 'Vertex', data: { position: 'position' }, deps: {} },
                { name: 'Edge', data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, deps: { source: 'Vertex', target: 'Vertex' } }
            ]
        }, sortStore);

        // Axiom rule A
        const { rule: ruleA } = buildComposableEdgesRule();
        ruleA.setIsAxiom(true);
        drawingStore.addDrawing('RuleA', ruleA, 'myStruct');

        // Derived rule B: proved using RuleA
        const { rule: ruleB } = buildComposableEdgesRule();
        ruleB.setProofTrace({
            version: PROOF_TRACE_VERSION,
            drawingName: 'RuleB',
            usedRuleNames: ['myStruct.RuleA'],
            steps: []
        });
        drawingStore.addDrawing('RuleB', ruleB, 'myStruct');

        // Definition rule C: reversible second-order rule
        const ruleC = buildSecondOrderRule();
        ruleC.setIsReversible(true);
        drawingStore.addDrawing('RuleC', ruleC, 'myStruct');

        // Rule D: not proved, not axiom, not definition
        const { rule: ruleD } = buildComposableEdgesRule();
        drawingStore.addDrawing('RuleD', ruleD, 'myStruct');

        // Availability initially: RuleA (axiom), RuleB (deduced from RuleA), RuleC (definition)
        let avail = drawingStore.getStructureRuleNames('myStruct', sortStore);
        expect(avail.has('RuleA')).toBe(true);
        expect(avail.has('RuleB')).toBe(true);
        expect(avail.has('RuleC')).toBe(true);
        expect(avail.has('RuleD')).toBe(false);

        // Mark RuleD as additional assumption: it becomes available immediately
        drawingStore.setAdditionalAssumption('RuleD', true);
        avail = drawingStore.getStructureRuleNames('myStruct', sortStore);
        expect(avail.has('RuleD')).toBe(true);

        // Additional assumptions are NOT saved when exporting to HRX
        const hrx = exportHrx(['RuleD'], sortStore, drawingStore);
        const parsed = parseHrx(hrx).sections;
        const savedDrawings = JSON.parse(parsed.get('myStruct/drawings.json')!);
        const savedD = savedDrawings.drawings.find((d: any) => d.name === 'RuleD');
        expect(savedD.isAxiom).toBeUndefined();
        expect(savedD.isAdditionalAssumption).toBeUndefined();
    });
});
