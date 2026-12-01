import { describe, expect, it } from 'vitest';
import {
    Drawing,
    DrawingStore,
    applyFirstOrderRule,
    findFirstOrderRuleApplications
} from './index.svelte.ts';
import { RocqRecorder } from './rocq_recording.svelte.ts';
import { PROOF_TRACE_VERSION, proofTracesEqual } from './proof_trace';
import type { ProofTrace } from './proof_trace';
import { replayRocqProofTrace } from './proof_trace_replay';
import { makeVertex, newSortStore } from './demo/helpers';

function recordedEqualityProof() {
    const sortStore = newSortStore();
    const store = new DrawingStore();

    const host = new Drawing(sortStore);
    makeVertex(host, 'a');
    makeVertex(host, 'b');
    store.addDrawing('Main', host);

    const rule = new Drawing(sortStore);
    const rx = makeVertex(rule, 'x');
    const ry = makeVertex(rule, 'y');
    rule.addLayer('conclusion', 'Conclusion', 'root');
    rule.newEqualityArtefact([rx, ry], 'conclusion');
    rule.setIsRule(true);
    store.addDrawing('EqRule', rule);

    const applications = findFirstOrderRuleApplications(rule, host);
    expect(applications.length).toBeGreaterThan(0);

    const recorder = new RocqRecorder();
    recorder.start(host, 'Main', sortStore);
    const snapshot = recorder.takeSnapshot()!;
    const applied = applyFirstOrderRule(rule, host, applications[0]);
    recorder.recordRuleApply(rule, 'EqRule', applications[0], host, applied, 'Main', sortStore, 'first');
    recorder.recordProveSuccess(host, null, null, 'Main');
    const { script, trace } = recorder.stopWithProofTrace();

    return { sortStore, store, snapshot, script, trace };
}

describe('proof trace', () => {
    it('records proof moves and replays the recorded script from the archive', () => {
        const { sortStore, store, snapshot, script, trace } = recordedEqualityProof();

        expect(trace.version).toBe(PROOF_TRACE_VERSION);
        expect(trace.drawingName).toBe('Main');
        expect(trace.usedRuleNames).toEqual(['EqRule']);
        expect(trace.steps.map(step => step.kind)).toEqual(['ruleApply', 'prove']);

        const ruleApply = trace.steps[0];
        if (ruleApply.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        expect(ruleApply.order).toBe('first');
        expect(ruleApply.matched.length).toBeGreaterThan(0);
        expect(ruleApply.derivedNames).toEqual([]);

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot);

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.stepCount).toBe(2);
        expect(replay.script).toBe(script);
        expect(replay.expectedScript).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
    });

    it('replays a duplicated artefact move', () => {
        const sortStore = newSortStore();
        const store = new DrawingStore();
        const host = new Drawing(sortStore);
        const a = makeVertex(host, 'a');
        const b = makeVertex(host, 'b');
        const f = host.newArtefact('Edge', { source: a, target: b }, { width: 2, bend: 0, label: 'f' }, 'root');
        store.addDrawing('Main', host);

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
        store.addDrawing('Main proof', snapshot);

        const replay = replayRocqProofTrace(trace, store, sortStore);
        expect(replay.script).toBe(script);
        expect(replay.matchesRecorded).toBe(true);
    });

    it('survives a saved-drawing JSON round trip', () => {
        const { sortStore, snapshot, trace } = recordedEqualityProof();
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
        store.addDrawing('Main', drawing);

        const imported = JSON.parse(JSON.stringify(
            DrawingStore.drawingToSavedDrawing('Main', drawing)
        ));
        imported.rocqProof = 'imported proof';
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
        store.addDrawing('Main', drawing);

        const identical = JSON.parse(JSON.stringify(
            DrawingStore.drawingToSavedDrawing('Main', drawing)
        ));
        expect(store.inspectDrawingImport(identical, sortStore).collision).toBe('duplicate');

        const scriptOnly = JSON.parse(JSON.stringify(identical));
        scriptOnly.rocqProof = 'different proof';
        expect(store.inspectDrawingImport(scriptOnly, sortStore).collision).toBe('proofOnly');

        const traceOnly = JSON.parse(JSON.stringify(identical));
        traceOnly.proofTrace = { ...trace, usedRuleNames: ['SomeRule'] };
        expect(store.inspectDrawingImport(traceOnly, sortStore).collision).toBe('proofOnly');
    });
});
