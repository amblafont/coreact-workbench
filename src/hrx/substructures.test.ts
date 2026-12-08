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
import { registerDefaultSorts } from '../default_sorts/index.ts';
import {
    buildComposableEdgesRule,
    makeDrawing,
    newSortStore
} from '../demo/helpers.ts';
import { PROOF_TRACE_VERSION } from '../proof_trace';
import { RocqRecorder } from '../rocq_recording.svelte.ts';
import { exportDrawingsToRocq, ruleParamBaseName } from '../rocq_export';
import { replayRocqProofTrace } from '../proof_trace_replay';
import { parseHrx } from './codec';
import { analyseHrxArchive, loadHrxArchive, validateHrxPlan } from './load';
import { exportHrx } from './export';

function setupDoublecategory(sortStore: SortStore, drawingStore: DrawingStore): void {
    const { rule } = buildComposableEdgesRule();
    drawingStore.addDrawing('Comp', rule);
    drawingStore.setStructure(
        'doublecategory',
        [],
        {
            vertical: { sorts: ['Edge', 'Triangle'], rules: ['Comp'] },
            horizontal: { sorts: ['Edge', 'Triangle'], rules: ['Comp'] }
        },
        sortStore
    );
}

function makeVerticalHost(sortStore: SortStore): Drawing {
    const host = new Drawing(sortStore);
    const v0 = host.newArtefact('Vertex', {}, { position: [0, 0], label: 'h0' }, 'root');
    const v1 = host.newArtefact('Vertex', {}, { position: [1, 0], label: 'h1' }, 'root');
    const v2 = host.newArtefact('Vertex', {}, { position: [2, 0], label: 'h2' }, 'root');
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
        expect(vEdge.dependencies).toEqual({ source: 'Vertex', target: 'Vertex' });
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
        expect(hEdge.dependencies).toEqual({ source: 'Vertex', target: 'Vertex' });

        // Un-remapped sort Vertex is unchanged
        const vertex = sortStore.getSort('Vertex')!;
        expect(vertex.dependencies).toEqual({});
        expect(vertex.substructureOf).toBeUndefined();
    });

    it('rejects Equality as part of a substructure and rejects invalid names', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        expect(() => {
            drawingStore.setStructure(
                'invalid',
                [],
                { sub: { sorts: ['Equality'] } },
                sortStore
            );
        }).toThrow(/Equality/);

        expect(() => {
            drawingStore.setStructure(
                'inv.alid',
                [],
                { sub: { sorts: ['Edge'] } },
                sortStore
            );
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
        expect(vInstance.substructure?.remap).toEqual({
            Edge: 'doublecategory.vertical.Edge',
            Triangle: 'doublecategory.vertical.Triangle'
        });

        const clone = drawingStore.instantiateRule(vInstance, sortStore)!;
        expect(new Set(clone.getArtefacts().map(a => a.sortName))).toEqual(
            new Set(['Vertex', 'doublecategory.vertical.Edge'])
        );
    });

    it('transports proof traces over substructure rules', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);

        const derived = makeDrawing();
        const v0 = derived.newArtefact('Vertex', {}, { position: [0, 0], label: 'd0' }, 'root');
        const v1 = derived.newArtefact('Vertex', {}, { position: [1, 0], label: 'd1' }, 'root');
        derived.newArtefact('Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'de' }, 'root');
        derived.addLayer('conclusion', 'Conclusion', 'root');
        derived.setIsRule(true);
        derived.setProofTrace({
            version: PROOF_TRACE_VERSION,
            drawingName: 'Host',
            usedRuleNames: ['Comp'],
            steps: []
        });
        drawingStore.addDrawing('Derived', derived);

        const instances = drawingStore.getStructureRuleInstances('doublecategory', sortStore);
        const derivedVName = substructureRuleName('doublecategory', 'vertical', 'Derived');
        expect(instances.has(derivedVName)).toBe(true);
        expect(instances.get(derivedVName)!.displayName).toBe('vertical.Derived');
    });

    it('does not remap a rule that mentions none of the substructure sorts', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);

        const unrelated = makeDrawing();
        unrelated.newArtefact('Vertex', {}, { position: [0, 0], label: 'u0' }, 'root');
        unrelated.addLayer('conclusion', 'Conclusion', 'root');
        unrelated.setIsRule(true);
        drawingStore.addDrawing('Unrelated', unrelated);

        const instances = drawingStore.getStructureRuleInstances('doublecategory', sortStore);
        expect(instances.has(substructureRuleName('doublecategory', 'vertical', 'Unrelated'))).toBe(false);
    });
});

describe('HRX archive round-trip with substructures', () => {
    it('exports base sorts and structures, omitting substructure sorts from sorts.json', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDoublecategory(sortStore, drawingStore);
        drawingStore.addDrawing('Host', makeVerticalHost(sortStore));

        const archive = exportHrx(['Host'], sortStore, drawingStore);
        const sections = parseHrx(archive).sections;

        const sortRecords = JSON.parse(sections.get('sorts.json')!) as Array<{ name: string }>;
        const sortNames = sortRecords.map(r => r.name);

        expect(sortNames).toContain('Vertex');
        expect(sortNames).toContain('Edge');
        expect(sortNames.some(n => n.includes('.'))).toBe(false);

        const structures = JSON.parse(sections.get('structures.json')!);
        expect(structures).toEqual([
            {
                name: 'doublecategory',
                substructures: {
                    vertical: { sorts: ['Edge', 'Triangle'], rules: ['Comp'] },
                    horizontal: { sorts: ['Edge', 'Triangle'], rules: ['Comp'] }
                },
                rules: []
            }
        ]);

        const importedSorts = new SortStore();
        registerDefaultSorts(importedSorts);
        const importedDrawings = new DrawingStore();
        loadHrxArchive(archive, importedSorts, importedDrawings);

        expect(importedSorts.getSort('doublecategory.vertical.Edge')).toBeDefined();
        const importedHost = importedDrawings.getDrawing('Host')!.drawing;
        expect(importedHost.getArtefacts().map(a => a.sortName)).toEqual([
            'Vertex',
            'Vertex',
            'Vertex',
            'doublecategory.vertical.Edge',
            'doublecategory.vertical.Edge'
        ]);
    });

    it('reports an error when a substructure sort is missing from the archive', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        const archive = [
            '<===> structures.json',
            JSON.stringify([
                {
                    name: 'Bad',
                    substructures: { sub: { sorts: ['Nonexistent'], rules: [] } },
                    rules: []
                }
            ])
        ].join('\n');

        const plan = analyseHrxArchive(archive, sortStore, drawingStore);
        const validation = validateHrxPlan(plan, sortStore, drawingStore);
        expect(validation.hasErrors).toBe(true);
        expect(validation.structureErrors.join(' ')).toMatch(/Substructure sort 'Nonexistent' for 'sub' is not available/);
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
        store.addDrawing('Main', host);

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
        store.addDrawing('Main proof', snapshot);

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
