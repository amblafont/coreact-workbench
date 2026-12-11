import { describe, expect, it } from 'vitest';
import {
    Drawing,
    DrawingStore,
    applyFirstOrderRule,
    applySecondOrderRule,
    findFirstOrderRuleApplications,
    findSecondOrderRuleApplications,
    getFirstOrderStatementChildLayer
} from './index.svelte.ts';
import { RocqRecorder } from './rocq_recording.svelte.ts';
import { PROOF_TRACE_VERSION, isProofTrace, parseProofTrace, proofTracesEqual } from './proof_trace';
import type { ProofTrace } from './proof_trace';
import { drawingExportNames, fieldNameSnapshot } from './rocq_export';
import { replayRocqProofTrace } from './proof_trace_replay';
import { makeEdge, makeVertex, newSortStore } from './test-support/helpers';

function recordedEqualityProof(beforeProve?: (host: Drawing, recorder: RocqRecorder) => void) {
    const sortStore = newSortStore();
    const store = new DrawingStore();

    const host = new Drawing(sortStore);
    makeVertex(host, 'a');
    makeVertex(host, 'b');
    store.addDrawing('Main', host, 'category');

    const rule = new Drawing(sortStore);
    const rx = makeVertex(rule, 'x');
    const ry = makeVertex(rule, 'y');
    rule.addLayer('conclusion', 'Conclusion', 'root');
    rule.newEqualityArtefact([rx, ry], 'conclusion');
    rule.setIsRule(true);
    store.addDrawing('EqRule', rule, 'category');

    const applications = findFirstOrderRuleApplications(rule, host);
    expect(applications.length).toBeGreaterThan(0);

    const recorder = new RocqRecorder();
    recorder.start(host, 'Main', sortStore);
    const snapshot = recorder.takeSnapshot()!;
    const applied = applyFirstOrderRule(rule, host, applications[0]);
    recorder.recordRuleApply(rule, 'EqRule', applications[0], host, applied, 'Main', sortStore);
    beforeProve?.(host, recorder);
    recorder.recordProveSuccess(host, null, null, 'Main');
    const { script, trace } = recorder.stopWithProofTrace();

    return { sortStore, store, snapshot, host, script, trace };
}

describe('proof trace', () => {
    it('records proof moves and replays the recorded script from the archive', () => {
        const { sortStore, store, snapshot, host, script, trace } = recordedEqualityProof();

        expect(trace.version).toBe(PROOF_TRACE_VERSION);
        expect(trace.drawingName).toBe('Main');
        expect(trace.usedRuleNames).toEqual(['EqRule']);
        expect(trace.steps.map(step => step.kind)).toEqual(['ruleApply', 'prove']);

        const ruleApply = trace.steps[0];
        if (ruleApply.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        expect(Array.isArray(ruleApply.matched)).toBe(false);
        expect(Object.keys(ruleApply.matched).length).toBeGreaterThan(0);
        expect(Object.values(ruleApply.matched).every(id => typeof id === 'string')).toBe(true);
        expect(Object.keys(ruleApply.created).length).toBeGreaterThan(0);
        expect(Object.values(ruleApply.created).every(id => host.getArtefactById(id) !== undefined)).toBe(true);
        expect(ruleApply.derived).toEqual([]);

        const prove = trace.steps[1];
        if (prove.kind !== 'prove') throw new Error('Expected a prove step.');
        expect('layerId' in prove).toBe(false);

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'category');

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.stepCount).toBe(2);
        expect(replay.script).toBe(script);
        expect(replay.expectedScript).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
    });

    it('keeps subgoal intros stable when a binder is renamed before the subgoal is proved', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();

        const host = new Drawing(sortStore);
        makeVertex(host, 'a');
        makeVertex(host, 'b');
        store.addDrawing('Main', host, 'category');

        const rule = new Drawing(sortStore);
        const rx = makeVertex(rule, 'x');
        const ry = makeVertex(rule, 'y');
        rule.addLayer('premise-1', 'Premise', 'root');
        makeEdge(rule, 'pe', rx, ry, 'premise-1');
        rule.addLayer('premise-1-child', 'Premise Child', 'premise-1');
        makeEdge(rule, 'pce', rx, ry, 'premise-1-child');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'ce', rx, ry, 'conclusion');
        rule.setIsRule(true);
        store.addDrawing('SecondOrderRule', rule, 'category');

        const recorder = new RocqRecorder();
        recorder.start(host, 'Main', sortStore);
        const snapshot = recorder.takeSnapshot()!;

        const apps = findSecondOrderRuleApplications(rule, host);
        expect(apps.length).toBeGreaterThan(0);
        const result = applySecondOrderRule(rule, host, apps[0], { hostName: 'Main', ruleName: 'SecondOrderRule' });
        const sub = result.derivedRules[0];
        store.addDrawing(sub.name, sub.drawing, 'category');
        recorder.recordRuleApply(
            rule,
            'SecondOrderRule',
            apps[0],
            host,
            { artefacts: result.hostArtefacts, created: result.hostCreated, derivedNames: result.derivedRules.map(d => d.name), derived: result.derivedRules },
            'Main',
            sortStore
        );

        const premiseEdge = sub.drawing.getArtefacts().find(art => art.data.label === 'pe')!;
        const before = fieldNameSnapshot(drawingExportNames(sub.drawing, sub.name, sortStore));
        premiseEdge.data.label = 'pf';
        const after = fieldNameSnapshot(drawingExportNames(sub.drawing, sub.name, sortStore));
        recorder.recordLabelChange(sub.name, premiseEdge.id, 'pe', 'pf', before, after);

        const childLayer = getFirstOrderStatementChildLayer(sub.drawing);
        expect(childLayer).not.toBeNull();
        const prove = sub.drawing.checkLayerProvable(childLayer!.id);
        expect(prove.provable).toBe(true);
        recorder.recordProveSuccess(sub.drawing, childLayer!.id, prove.match ?? null, sub.name);
        recorder.recordProveSuccess(host, null, null, 'Main');
        const { script, trace } = recorder.stopWithProofTrace();

        expect(script).toContain('intros_sigma_named pe.');
        expect(script).toContain('rename pe into pf.');
        expect(script).not.toContain('intros_sigma_named pf.');

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'category');

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.script).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
    });

    it('records created artefact ids for host and derived drawings', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();

        const host = new Drawing(sortStore);
        makeVertex(host, 'a');
        makeVertex(host, 'b');
        store.addDrawing('Main', host, 'category');

        const rule = new Drawing(sortStore);
        const rx = makeVertex(rule, 'x');
        const ry = makeVertex(rule, 'y');
        rule.addLayer('premise', 'Premise', 'root');
        makeEdge(rule, 'pe', rx, ry, 'premise');
        rule.addLayer('premise-child', 'Premise Child', 'premise');
        makeEdge(rule, 'pce', rx, ry, 'premise-child');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'ce', rx, ry, 'conclusion');
        rule.setIsRule(true);
        store.addDrawing('SecondOrderRule', rule, 'category');

        const recorder = new RocqRecorder();
        recorder.start(host, 'Main', sortStore);
        const snapshot = recorder.takeSnapshot()!;
        const applications = findSecondOrderRuleApplications(rule, host);
        expect(applications.length).toBeGreaterThan(0);
        const result = applySecondOrderRule(rule, host, applications[0], {
            hostName: 'Main',
            ruleName: 'SecondOrderRule'
        });
        const derived = result.derivedRules[0];
        store.addDrawing(derived.name, derived.drawing, 'category');
        recorder.recordRuleApply(
            rule,
            'SecondOrderRule',
            applications[0],
            host,
            {
                artefacts: result.hostArtefacts,
                created: result.hostCreated,
                derivedNames: result.derivedRules.map(item => item.name),
                derived: result.derivedRules
            },
            'Main',
            sortStore
        );
        const { script, trace } = recorder.stopWithProofTrace();

        const ruleApply = trace.steps[0];
        if (ruleApply.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        expect(ruleApply.derived).toHaveLength(1);
        expect(ruleApply.derived[0].name).toBe(derived.name);
        expect(Object.keys(ruleApply.created).length).toBeGreaterThan(0);
        expect(Object.values(ruleApply.created).every(id => host.getArtefactById(id) !== undefined)).toBe(true);

        const derivedCreated = ruleApply.derived[0].created;
        expect(derivedCreated).toBeDefined();
        expect(Object.keys(derivedCreated!).length).toBeGreaterThan(0);
        expect(Object.values(derivedCreated!).every(id => derived.drawing.getArtefactById(id) !== undefined)).toBe(true);

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'category');

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.script).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
    });

    it('rejects a trace whose created artefact id differs on replay', () => {
        const { sortStore, store, snapshot, trace } = recordedEqualityProof();
        const tampered = JSON.parse(JSON.stringify(trace)) as ProofTrace;
        const ruleApply = tampered.steps[0];
        if (ruleApply.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        const sourceId = Object.keys(ruleApply.created)[0];
        ruleApply.created[sourceId] = 'a999999';

        snapshot.setProofTrace(tampered);
        store.addDrawing('Main proof', snapshot, 'category');

        expect(() => replayRocqProofTrace(tampered, store, sortStore))
            .toThrow(/created artefact ids/);
    });

    it('rejects the former derivedNames shape', () => {
        const { trace } = recordedEqualityProof();
        const legacy = JSON.parse(JSON.stringify(trace));
        const ruleApply = legacy.steps[0];
        delete ruleApply.created;
        delete ruleApply.derived;
        ruleApply.derivedNames = [];

        expect(isProofTrace(legacy)).toBe(false);
        expect(() => parseProofTrace(legacy)).toThrow(/Invalid proof trace/);
    });

    it('replays a duplicated artefact move', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();
        const host = new Drawing(sortStore);
        const a = makeVertex(host, 'a');
        const b = makeVertex(host, 'b');
        const f = host.newArtefact('category.Edge', { source: a, target: b }, { width: 2, bend: 0, label: 'f' }, 'root');
        store.addDrawing('Main', host, 'category');

        const recorder = new RocqRecorder();
        recorder.start(host, 'Main', sortStore);
        const snapshot = recorder.takeSnapshot()!;
        const { artefact: copy } = host.duplicateArtefact(
            f,
            { source: a, target: b },
            { width: 2, bend: 0, label: 'f_copy' },
            'root'
        );
        recorder.recordDuplicate(host, f, copy, 'Main', sortStore);
        recorder.recordProveSuccess(host, null, null, 'Main');
        const { script, trace } = recorder.stopWithProofTrace();

        expect(trace.steps.map(step => step.kind)).toEqual(['duplicate', 'prove']);
        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'category');

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.script).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
    });

    it('batches data changes between proof steps and replays them', () => {
        let firstVertexId = '';
        let secondVertexId = '';
        const { sortStore, store, snapshot, script, trace } = recordedEqualityProof((host, recorder) => {
            const vertices = host.getArtefacts().filter(art => art.sortName === 'category.Vertex');
            const firstVertex = vertices[0];
            const secondVertex = vertices[1];
            firstVertexId = firstVertex.id;
            secondVertexId = secondVertex.id;
            const before = fieldNameSnapshot(drawingExportNames(host, 'Main', host.sortStore));
            const firstOldLabel = typeof firstVertex.data.label === 'string' ? firstVertex.data.label : null;
            const secondOldLabel = typeof secondVertex.data.label === 'string' ? secondVertex.data.label : null;
            recorder.recordDataChange('Main', firstVertexId, 'position', [1, 2]);
            recorder.recordDataChange('Main', firstVertexId, 'position', [3, 4]);
            delete firstVertex.data.label;
            secondVertex.data.label = 'beta';
            const after = fieldNameSnapshot(drawingExportNames(host, 'Main', host.sortStore));
            recorder.recordLabelChange('Main', firstVertexId, firstOldLabel, null, before, after);
            recorder.recordLabelChange('Main', secondVertexId, secondOldLabel, 'beta', before, after);
        });

        expect(trace.steps.map(step => step.kind)).toEqual(['ruleApply', 'dataChange', 'prove']);
        const dataStep = trace.steps[1];
        if (dataStep.kind !== 'dataChange') throw new Error('Expected a data change step.');
        expect(dataStep.changes[firstVertexId]).toMatchObject({ position: [3, 4], label: null });
        expect(dataStep.changes[secondVertexId]).toMatchObject({ label: 'beta' });

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'category');

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.script).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
        const first = replay.hostDrawing.getArtefactById(firstVertexId)!;
        const second = replay.hostDrawing.getArtefactById(secondVertexId)!;
        expect(first.data.position).toEqual([3, 4]);
        expect(first.data).not.toHaveProperty('label');
        expect(second.data.label).toBe('beta');
    });

    it('starts a new data batch after each proof step and drops trailing data', () => {
        const sortStore = newSortStore();
        const host = new Drawing(sortStore);
        const first = makeVertex(host, 'a');
        const second = makeVertex(host, 'b');

        const recorder = new RocqRecorder();
        recorder.start(host, 'Main', sortStore);
        recorder.recordDataChange('Main', first.id, 'position', [1, 1]);
        recorder.recordRename('old', 'renamed', 'Main');
        recorder.recordDataChange('Main', second.id, 'position', [2, 2]);
        recorder.recordRename('renamed', 'final', 'Main');
        recorder.recordDataChange('Main', first.id, 'position', [9, 9]);
        const { trace } = recorder.stopWithProofTrace();

        expect(trace.steps.map(step => step.kind)).toEqual([
            'dataChange',
            'dataChange'
        ]);
        const firstBatch = trace.steps[0];
        const secondBatch = trace.steps[1];
        if (firstBatch.kind !== 'dataChange' || secondBatch.kind !== 'dataChange') {
            throw new Error('Expected two data change steps.');
        }
        expect(firstBatch.changes[first.id]).toMatchObject({ position: [1, 1] });
        expect(secondBatch.changes[second.id]).toMatchObject({ position: [2, 2] });
    });

    it('rejects malformed data changes', () => {
        const trace = {
            version: PROOF_TRACE_VERSION,
            drawingName: 'Main',
            usedRuleNames: [],
            steps: [{
                kind: 'dataChange',
                hostActiveName: 'Main',
                changes: { a1: { constructor: 1 } }
            }]
        };
        expect(isProofTrace(trace)).toBe(false);
        expect(() => parseProofTrace(trace)).toThrow(/Invalid proof trace/);

        const malformedPosition = {
            ...trace,
            steps: [{
                kind: 'dataChange',
                hostActiveName: 'Main',
                changes: { a1: { position: [1] } }
            }]
        };
        expect(isProofTrace(malformedPosition)).toBe(false);
    });

    it('normalises legacy array-of-pairs matches to maps', () => {
        const { trace } = recordedEqualityProof();
        const legacy = {
            ...trace,
            steps: trace.steps.map(step => {
                if (step.kind === 'ruleApply') {
                    return { ...step, matched: Object.entries(step.matched) };
                }
                if (step.kind === 'prove') {
                    return { ...step, match: step.match ? Object.entries(step.match) : null };
                }
                return step;
            })
        };

        expect(isProofTrace(legacy)).toBe(false);
        const normalized = parseProofTrace(legacy);
        expect(isProofTrace(normalized)).toBe(true);
        expect(proofTracesEqual(normalized, trace)).toBe(true);
    });

    it('compares match maps without depending on key order', () => {
        const makeTrace = (matched: Record<string, string>): ProofTrace => ({
            version: PROOF_TRACE_VERSION,
            drawingName: 'Main',
            usedRuleNames: ['Rule'],
            steps: [{
                kind: 'ruleApply',
                hostActiveName: 'Main',
                ruleName: 'Rule',
                matched,
                created: {},
                derived: []
            }]
        });

        expect(proofTracesEqual(makeTrace({ a: '1', b: '2' }), makeTrace({ b: '2', a: '1' }))).toBe(true);
        expect(proofTracesEqual(makeTrace({ a: '1' }), makeTrace({ a: '2' }))).toBe(false);
    });

    it('survives a saved-drawing JSON round trip with data changes', () => {
        const { sortStore, snapshot, trace } = recordedEqualityProof((host, recorder) => {
            const vertex = host.getArtefacts().find(art => art.sortName === 'category.Vertex')!;
            recorder.recordDataChange('Main', vertex.id, 'position', [7, 8]);
        });
        expect(trace.steps.some(step => step.kind === 'dataChange')).toBe(true);
        snapshot.setProofTrace(trace);

        const saved = DrawingStore.drawingToSavedDrawing('Main proof', snapshot);
        const parsed = JSON.parse(JSON.stringify(saved));
        const hydrated = DrawingStore.hydrateDrawing(parsed, sortStore);

        expect(hydrated.proofTrace).not.toBeNull();
        expect(proofTracesEqual(hydrated.proofTrace, trace)).toBe(true);
    });

    it('classifies proof-only differences and applies either side', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();
        const drawing = new Drawing(sortStore);
        makeVertex(drawing, 'a');
        makeVertex(drawing, 'b');
        drawing.setRocqProof('existing proof');
        const existingTrace: ProofTrace = {
            version: PROOF_TRACE_VERSION,
            drawingName: 'Main',
            usedRuleNames: [],
            steps: []
        };
        drawing.setProofTrace(existingTrace);
        store.addDrawing('Main', drawing, 'category');

        const imported = JSON.parse(JSON.stringify(
            DrawingStore.drawingToSavedDrawing('Main', drawing)
        ));
        imported.rocqProof = 'imported proof';
        imported.structureName = 'category';
        const importedTrace: ProofTrace = {
            ...existingTrace,
            usedRuleNames: ['SomeRule']
        };
        imported.proofTrace = importedTrace;

        const proofOnly = store.inspectDrawingImport(imported, sortStore);
        expect(proofOnly.collision).toBe('proofOnly');
        expect(proofOnly.proofDiffers).toBe(true);
        expect(proofOnly.traceDiffers).toBe(true);

        store.importSavedDrawingWithProofChoice(imported, sortStore, false);
        expect(store.getDrawing('Main')!.drawing.rocqProof).toBe('existing proof');
        expect(proofTracesEqual(store.getDrawing('Main')!.drawing.proofTrace, existingTrace)).toBe(true);

        store.importSavedDrawingWithProofChoice(imported, sortStore, true);
        expect(store.getDrawing('Main')!.drawing.rocqProof).toBe('imported proof');
        expect(proofTracesEqual(store.getDrawing('Main')!.drawing.proofTrace, importedTrace)).toBe(true);
    });

    it('treats identical proofs and traces as duplicates, but a one-sided difference as proof-only', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();
        const drawing = new Drawing(sortStore);
        makeVertex(drawing, 'a');
        drawing.setRocqProof('proof');
        const trace: ProofTrace = {
            version: PROOF_TRACE_VERSION,
            drawingName: 'Main',
            usedRuleNames: [],
            steps: []
        };
        drawing.setProofTrace(trace);
        store.addDrawing('Main', drawing, 'category');

        const identical = JSON.parse(JSON.stringify(
            DrawingStore.drawingToSavedDrawing('Main', drawing)
        ));
        identical.structureName = 'category';
        expect(store.inspectDrawingImport(identical, sortStore).collision).toBe('duplicate');

        const scriptOnly = JSON.parse(JSON.stringify(identical));
        scriptOnly.rocqProof = 'different proof';
        expect(store.inspectDrawingImport(scriptOnly, sortStore).collision).toBe('proofOnly');

        const traceOnly = JSON.parse(JSON.stringify(identical));
        traceOnly.proofTrace = { ...trace, usedRuleNames: ['SomeRule'] };
        expect(store.inspectDrawingImport(traceOnly, sortStore).collision).toBe('proofOnly');
    });
});
