import { describe, expect, it } from 'vitest';
import {
    Drawing,
    DrawingStore,
    SortStore,
    applyFirstOrderRule,
    findFirstOrderRuleApplications,
    substructureSortName,
    substructureRuleName
} from '../index.svelte.ts';
import { registerDefaultSorts } from '../test-support/defaultHrx';
import {
    buildComposableEdgesRule,
    makeDrawing,
    newSortStore
} from '../test-support/helpers.ts';
import { PROOF_TRACE_VERSION } from '../proof_trace';
import { RocqRecorder } from '../rocq_recording.svelte.ts';
import { exportDrawingsToRocq, ruleParamBaseName } from '../rocq_export';
import { replayRocqProofTrace } from '../proof_trace_replay';
import { parseHrx } from './codec';
import { analyseHrxArchive, loadHrxArchive, validateHrxPlan } from './load';
import { exportHrx } from './export';

function setupDoublecategory(sortStore: SortStore, drawingStore: DrawingStore): void {
    registerDefaultSorts(sortStore, drawingStore);
    const { rule } = buildComposableEdgesRule();
    rule.setIsAxiom(true);
    drawingStore.addDrawing('Comp', rule, 'category');
    drawingStore.setStructure({
        name: 'doublecategory',
        sorts: [
            { name: 'Vertex', copyOf: 'category.Vertex' }
        ],
        substructures: {
            vertical: { structure: 'category', remap: { 'Vertex': 'Vertex' } },
            horizontal: { structure: 'category', remap: { 'Vertex': 'Vertex' } }
        }
    }, sortStore);
}

function makeVerticalHost(sortStore: SortStore): Drawing {
    const host = new Drawing(sortStore);
    const v0 = host.newArtefact('doublecategory.Vertex', {}, { position: [0, 0], label: 'h0' }, 'root');
    const v1 = host.newArtefact('doublecategory.Vertex', {}, { position: [1, 0], label: 'h1' }, 'root');
    const v2 = host.newArtefact('doublecategory.Vertex', {}, { position: [2, 0], label: 'h2' }, 'root');
    const edgeSort = substructureSortName('doublecategory', 'vertical', 'Edge');
    host.newArtefact(edgeSort, { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e1' }, 'root');
    host.newArtefact(edgeSort, { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root');
    return host;
}

describe('structure substructures and sort materialization', () => {
    it('materializes substructure sorts sharing un-remapped sorts', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);

        const vEdge = sortStore.getSort('doublecategory.vertical.Edge')!;
        expect(vEdge).toBeDefined();
        expect(vEdge.dependencies).toEqual({ source: 'doublecategory.Vertex', target: 'doublecategory.Vertex' });
        expect(vEdge.substructureOf).toEqual({
            structure: 'doublecategory',
            substructure: 'vertical',
            source: 'Edge'
        });

        const vTri = sortStore.getSort('doublecategory.vertical.Triangle')!;
        expect(vTri).toBeDefined();
        expect(vTri.dependencies).toEqual({
            '1': 'doublecategory.vertical.Edge',
            '2': 'doublecategory.vertical.Edge',
            'o': 'doublecategory.vertical.Edge'
        });

        const hEdge = sortStore.getSort('doublecategory.horizontal.Edge')!;
        expect(hEdge).toBeDefined();
        expect(hEdge.dependencies).toEqual({ source: 'doublecategory.Vertex', target: 'doublecategory.Vertex' });

        // Copied sort doublecategory.Vertex exists and shares the same definition
        const vVertex = sortStore.getSort('doublecategory.Vertex')!;
        expect(vVertex).toBeDefined();
        expect(vVertex.copyOf).toBe('category.Vertex');
        expect(vVertex.dependencies).toEqual({});
    });

    it('rejects invalid structure names with dots', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        expect(() => {
            drawingStore.setStructure({
                name: 'inv.alid',
                substructures: { sub: { structure: 'category' } }
            }, sortStore);
        }).toThrow(/dots/);
    });
});

describe('substructure rule instances', () => {
    it('exposes rule instances under the substructure display name and remapped sorts', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);

        const instances = drawingStore.getStructureRuleInstances('doublecategory', sortStore);
        const vName = substructureRuleName('doublecategory', 'vertical', 'Comp');
        const vInstance = instances.get(vName)!;

        expect(vInstance).toBeDefined();
        expect(vInstance.displayName).toBe('vertical.Comp');
        expect(vInstance.sourceName).toBe('Comp');

        const clone = drawingStore.instantiateRule(vInstance, sortStore)!;
        expect(new Set(clone.getArtefacts().map(a => a.sortName))).toEqual(
            new Set(['doublecategory.Vertex', 'doublecategory.vertical.Edge'])
        );
    });

    it('transports proof traces over substructure rules', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);

        const derived = makeDrawing();
        const v0 = derived.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'd0' }, 'root');
        const v1 = derived.newArtefact('category.Vertex', {}, { position: [1, 0], label: 'd1' }, 'root');
        derived.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'de' }, 'root');
        derived.addLayer('conclusion', 'Conclusion', 'root');
        derived.setIsRule(true);
        derived.setProofTrace({
            version: PROOF_TRACE_VERSION,
            drawingName: 'Host',
            usedRuleNames: ['Comp'],
            steps: []
        });
        drawingStore.addDrawing('Derived', derived, 'category');

        const instances = drawingStore.getStructureRuleInstances('doublecategory', sortStore);
        const derivedVName = substructureRuleName('doublecategory', 'vertical', 'Derived');
        expect(instances.has(derivedVName)).toBe(true);
        expect(instances.get(derivedVName)!.displayName).toBe('vertical.Derived');
    });
});

describe('HRX archive round-trip with substructures', () => {
    it('exports structures and their drawings', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);
        drawingStore.addDrawing('Host', makeVerticalHost(sortStore), 'doublecategory');

        const archive = exportHrx(['Host'], sortStore, drawingStore);
        const sections = parseHrx(archive).sections;

        expect(sections.has('structures.json')).toBe(true);
        const structures = JSON.parse(sections.get('structures.json')!);
        const structNames = structures.map((s: { name: string }) => s.name);
        expect(structNames).toContain('category');
        expect(structNames).toContain('doublecategory');

        const importedSorts = new SortStore();
        const importedDrawings = new DrawingStore();
        loadHrxArchive(archive, importedSorts, importedDrawings);

        expect(importedSorts.getSort('doublecategory.vertical.Edge')).toBeDefined();
        const importedHost = importedDrawings.getDrawing('Host')!.drawing;
        expect(importedHost.getArtefacts().map(a => a.sortName)).toEqual([
            'doublecategory.Vertex',
            'doublecategory.Vertex',
            'doublecategory.Vertex',
            'doublecategory.vertical.Edge',
            'doublecategory.vertical.Edge'
        ]);
    });

    it('localizes substructure dependency paths on export', () => {
        const drawingStore = new DrawingStore();
        drawingStore.setStructure({
            name: 'doublecategory',
            sorts: [
                { name: 'Vertex', copyOf: 'category.Vertex' },
                { name: 'Pair', deps: { left: 'doublecategory.vertical.Edge', right: 'vertical.Edge' } }
            ],
            substructures: {
                vertical: { structure: 'category', remap: { Vertex: 'Vertex' } }
            }
        });

        expect(drawingStore.getStructure('doublecategory')?.sorts?.find(sort => sort.name === 'Pair')?.deps).toEqual({
            left: 'vertical.Edge',
            right: 'vertical.Edge'
        });

        const archive = exportHrx([], new SortStore(), drawingStore);
        const structures = JSON.parse(parseHrx(archive).sections.get('structures.json')!) as Array<any>;
        const exported = structures.find(structure => structure.name === 'doublecategory');
        expect(exported.sorts.find((sort: any) => sort.name === 'Pair').deps).toEqual({
            left: 'vertical.Edge',
            right: 'vertical.Edge'
        });
    });

    it('reports an error when a substructure references an unavailable structure', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        const archive = [
            '<===> structures.json',
            JSON.stringify([
                {
                    name: 'Bad',
                    substructures: { sub: { structure: 'Nonexistent' } }
                }
            ])
        ].join('\n');

        const plan = analyseHrxArchive(archive, sortStore, drawingStore);
        const validation = validateHrxPlan(plan, sortStore, drawingStore);
        expect(validation.hasErrors).toBe(true);
        expect(validation.structureErrors.join(' ')).toMatch(/references structure 'Nonexistent' which is not available/);
    });
});

describe('substructure rules in proofs', () => {
    it('records, replays, and exports a proof that applies a substructure rule', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();
        setupDoublecategory(sortStore, store);

        const instanceName = substructureRuleName('doublecategory', 'vertical', 'Comp');
        const instance = store.instantiateRule(
            store.getStructureRuleInstances('doublecategory', sortStore).get(instanceName)!,
            sortStore
        )!;

        const host = makeVerticalHost(sortStore);
        store.addDrawing('Main', host, 'doublecategory');

        const applications = findFirstOrderRuleApplications(instance, host);
        expect(applications.length).toBeGreaterThan(0);

        const recorder = new RocqRecorder();
        recorder.start(host, 'Main', sortStore);
        const snapshot = recorder.takeSnapshot()!;
        const applied = applyFirstOrderRule(instance, host, applications[0]);
        recorder.recordRuleApply(instance, instanceName, applications[0], host, applied, 'Main', sortStore);
        const { script, trace } = recorder.stopWithProofTrace();

        const step = trace.steps[0];
        if (step.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        expect(step.ruleName).toBe(instanceName);
        expect(trace.usedRuleNames).toEqual([instanceName]);

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'doublecategory');

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.script).toBe(script);
        expect(replay.stepCount).toBe(1);

        const code = exportDrawingsToRocq(
            [{ name: 'Main proof', drawing: snapshot }],
            sortStore,
            store
        );
        expect(code).toContain(`Parameter ${ruleParamBaseName(instanceName)} :`);
        expect(code).toContain('Parameter doublecategory_vertical_Edge :');
    });
});
