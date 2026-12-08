import { describe, expect, it } from 'vitest';
import {
    Drawing,
    DrawingStore,
    SortStore,
    applyFirstOrderRule,
    findFirstOrderRuleApplications,
    normalizeSortRemap,
    ruleCopyName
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

function addRemappedSorts(sortStore: SortStore): void {
    sortStore.newSortCopy('Vertex2', 'Vertex');
    sortStore.newSortCopy('Edge2', 'Edge', { Vertex: 'Vertex2' });
}

function makeRemappedHost(sortStore: SortStore): Drawing {
    const host = new Drawing(sortStore);
    const v0 = host.newArtefact('Vertex2', {}, { position: [0, 0], label: 'h0' }, 'root');
    const v1 = host.newArtefact('Vertex2', {}, { position: [1, 0], label: 'h1' }, 'root');
    const v2 = host.newArtefact('Vertex2', {}, { position: [2, 0], label: 'h2' }, 'root');
    host.newArtefact('Edge2', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e1' }, 'root');
    host.newArtefact('Edge2', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root');
    return host;
}

describe('sort copies', () => {
    it('materializes a full copy of the source sort', () => {
        const sortStore = newSortStore();
        const source = sortStore.getSort('Edge')!;
        sortStore.newSortCopy('Vertex2', 'Vertex');
        sortStore.newSortCopy('Edge2', 'Edge', { Vertex: 'Vertex2' });

        const copy = sortStore.getSort('Edge2')!;
        expect(copy.dependencies).toEqual({ source: 'Vertex2', target: 'Vertex2' });
        expect(copy.attributes).toEqual(source.attributes);
        expect(copy.equations.map(equation => equation.raw))
            .toEqual(source.equations.map(equation => equation.raw));
        expect(copy.drawFunction).toBe(source.drawFunction);
        expect(copy.copyOf).toEqual({ source: 'Edge', remap: { Vertex: 'Vertex2' } });
    });

    it('rejects unknown remap keys, unknown targets, and copying Equality', () => {
        const sortStore = newSortStore();
        sortStore.newSortCopy('Vertex2', 'Vertex');

        expect(() => sortStore.newSortCopy('Edge2', 'Edge', { Edge: 'Vertex2' }))
            .toThrow(/not a dependency sort/);
        expect(() => sortStore.newSortCopy('Edge2', 'Edge', { Vertex: 'Missing' }))
            .toThrow(/is not defined/);
        expect(() => sortStore.newSortCopy('Equality2', 'Equality'))
            .toThrow(/cannot be copied/);
        expect(() => sortStore.newSortCopy('Vertex2', 'Vertex'))
            .toThrow(/already defined/);
    });

    it('sorts remap keys for canonical identity', () => {
        expect(normalizeSortRemap({ B: 'Y', A: 'X' }))
            .toEqual({ A: 'X', B: 'Y' });
    });

    it('exports and reimports copies as shorthand, without a draw body', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        drawingStore.addDrawing('Host', makeRemappedHost(sortStore));

        const sections = parseHrx(exportHrx(['Host'], sortStore, drawingStore)).sections;
        const records = JSON.parse(sections.get('sorts.json')!) as Array<Record<string, unknown>>;

        expect(records).toContainEqual({ name: 'Vertex2', copyOf: 'Vertex', remap: {} });
        expect(records).toContainEqual({
            name: 'Edge2',
            copyOf: 'Edge',
            remap: { Vertex: 'Vertex2' }
        });
        expect(sections.has('sorts/Vertex2.js')).toBe(false);
        expect(sections.has('sorts/Edge2.js')).toBe(false);

        const importedSorts = new SortStore();
        registerDefaultSorts(importedSorts);
        const importedDrawings = new DrawingStore();
        loadHrxArchive(exportHrx(['Host'], sortStore, drawingStore), importedSorts, importedDrawings);

        const edge2 = importedSorts.getSort('Edge2')!;
        expect(edge2.dependencies).toEqual({ source: 'Vertex2', target: 'Vertex2' });
        expect(edge2.copyOf).toEqual({ source: 'Edge', remap: { Vertex: 'Vertex2' } });
        expect(importedDrawings.getDrawing('Host')!.drawing.getArtefacts().map(a => a.sortName))
            .toEqual(['Vertex2', 'Vertex2', 'Vertex2', 'Edge2', 'Edge2']);
    });

    it('reports an invalid remap while analysing an archive', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        const archive = [
            '<===> sorts.json',
            JSON.stringify([
                { name: 'Edge2', copyOf: 'Edge', remap: { Edge: 'Vertex' } }
            ])
        ].join('\n');

        const plan = analyseHrxArchive(archive, sortStore, drawingStore);
        expect(plan.sorts.find(row => row.name === 'Edge2')?.error)
            .toMatch(/not a dependency sort/);
    });
});

describe('structure rule copies', () => {
    it('exposes a virtual instance under the source display name and remapped sorts', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);
        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);

        const instances = drawingStore.getStructureRuleInstances('Mono', sortStore);
        const name = ruleCopyName('Comp', remap);
        const instance = instances.get(name)!;

        expect(instance.displayName).toBe('Comp');
        expect(instance.sourceName).toBe('Comp');
        expect(instance.remap).toEqual({ Edge: 'Edge2', Vertex: 'Vertex2' });

        const clone = drawingStore.instantiateRule(instance, sortStore)!;
        expect(new Set(clone.getArtefacts().map(a => a.sortName)))
            .toEqual(new Set(['Vertex2', 'Edge2']));
        expect(drawingStore.getDrawing(name)).toBeUndefined();
    });

    it('seeds a remap family that transports proof traces over the remap', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);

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

        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);
        const instances = drawingStore.getStructureRuleInstances('Mono', sortStore);

        expect(instances.has(ruleCopyName('Comp', remap))).toBe(true);
        const derivedInstance = instances.get(ruleCopyName('Derived', remap))!;
        expect(derivedInstance.displayName).toBe('Derived');
        expect(instances.has('Derived')).toBe(false);
    });

    it('does not transport a rule that mentions none of the remapped sorts', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);

        const unrelated = makeDrawing();
        unrelated.newArtefact('Vertex', {}, { position: [0, 0], label: 'u0' }, 'root');
        unrelated.addLayer('conclusion', 'Conclusion', 'root');
        unrelated.setIsRule(true);
        drawingStore.addDrawing('Unrelated', unrelated);

        // Only Edge is remapped, and this rule has no Edge artefact.
        const remap = { Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);
        const instances = drawingStore.getStructureRuleInstances('Mono', sortStore);

        expect(instances.has(ruleCopyName('Unrelated', remap))).toBe(false);
    });

    it('exports the source rule and keeps the copy shorthand in structures.json', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);
        drawingStore.addDrawing('Host', makeRemappedHost(sortStore));
        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);

        const archive = exportHrx(['Host'], sortStore, drawingStore);
        const sections = parseHrx(archive).sections;

        expect(JSON.parse(sections.get('structures.json')!)[0].rules).toEqual([
            { copyOf: 'Comp', remap }
        ]);
        const drawings = JSON.parse(sections.get('drawings.json')!) as {
            drawings: Array<{ name: string }>;
        };
        expect(drawings.drawings.map(drawing => drawing.name)).toContain('Comp');
        expect(drawings.drawings.map(drawing => drawing.name)
            .some(name => name.includes('→'))).toBe(false);

        const importedSorts = newSortStore();
        const importedDrawings = new DrawingStore();
        const result = loadHrxArchive(archive, importedSorts, importedDrawings);

        expect(result.structuresAdded).toEqual(['Mono']);
        expect(importedDrawings.getStructure('Mono')).toEqual({
            name: 'Mono',
            rules: [{ copyOf: 'Comp', remap }]
        });
        const instances = importedDrawings.getStructureRuleInstances('Mono', importedSorts);
        expect(instances.get(ruleCopyName('Comp', remap))?.displayName).toBe('Comp');
    });

    it('validates that a remap key is a sort the source rule uses', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);
        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);
        const archive = exportHrx([], sortStore, drawingStore);

        const badArchive = archive.replace(
            /"rules": \[[\s\S]*?\]/,
            '"rules": [{ "copyOf": "Comp", "remap": { "Triangle": "Vertex2" } }]'
        );
        const plan = analyseHrxArchive(badArchive, sortStore, drawingStore);
        const validation = validateHrxPlan(plan, sortStore, drawingStore);

        expect(validation.hasErrors).toBe(true);
        expect(validation.structureErrors.join(' ')).toMatch(/does not use sort 'Triangle'/);
    });

    it('validates that a remap target sort is available', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const drawingStore = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);
        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);
        const archive = exportHrx([], sortStore, drawingStore);

        const badArchive = archive.replace(
            /"rules": \[[\s\S]*?\]/,
            '"rules": [{ "copyOf": "Comp", "remap": { "Vertex": "Missing" } }]'
        );
        const plan = analyseHrxArchive(badArchive, sortStore, drawingStore);
        const validation = validateHrxPlan(plan, sortStore, drawingStore);

        expect(validation.hasErrors).toBe(true);
        expect(validation.structureErrors.join(' ')).toMatch(/target sort 'Missing' is not available/);
    });
});

describe('remapped rule copies in proofs', () => {
    it('records, replays, and exports a proof that applies a virtual copy', () => {
        const sortStore = newSortStore();
        addRemappedSorts(sortStore);
        const store = new DrawingStore();
        const { rule } = buildComposableEdgesRule();
        store.addDrawing('Comp', rule);

        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        store.setStructure('Mono', [{ copyOf: 'Comp', remap }]);
        const instanceName = ruleCopyName('Comp', remap);
        const instance = store.instantiateRule(
            store.getStructureRuleInstances('Mono', sortStore).get(instanceName)!,
            sortStore
        )!;

        const host = makeRemappedHost(sortStore);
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
    });
});
