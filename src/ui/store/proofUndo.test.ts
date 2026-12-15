import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SvelteSet } from 'svelte/reactivity';
import { Artefact, Drawing } from '../../index.svelte.ts';
import { registerDefaultSorts } from '../../test-support/buildDemo';
import {
    buildComposableEdgesRule,
    buildEdgeEndpointEqualityRule,
    makeEdge,
    makeVertex
} from '../../test-support/helpers';
import { sortStore, drawingStore, getDrawing, rocqRecorder, ui } from './state.svelte.ts';
import { canUndoProofStep, undoProofStep, clearProofUndoHistory } from './proofUndo.svelte.ts';
import {
    closeProofEditor,
    closeCodeExport,
    setActiveDrawing,
    pendingProofCount,
    recordProvableGoal,
    toggleProofRecording
} from './drawings';
import {
    setArtefactDataField,
    setInspectedLabel,
    startMergeMode,
    selectMergeArtefact,
    performMerge,
    startDuplicateArtefact,
    createDraftArtefact
} from './editing';
import { applyRuleAt, toggleAutoApplyEqualityRules } from './rules';

describe('proof step undo', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        ui.autoApplyEqualityRules = false;
        ui.filterNoProgressMatches = true;
        ui.filterSolvesGoalMatches = false;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.exportSelection = new SvelteSet();
        closeProofEditor();
        closeCodeExport();
        vi.stubGlobal('confirm', () => true);
        clearProofUndoHistory();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        ui.autoApplyEqualityRules = false;
        ui.exportSelection = new SvelteSet();
        closeProofEditor();
        closeCodeExport();
        if (rocqRecorder.isActive()) {
            rocqRecorder.stop();
        }
        clearProofUndoHistory();
    });

    function startRecording(stmt: Drawing, name = 'Statement'): void {
        drawingStore.addDrawing(name, stmt, 'category');
        ui.activeDrawingName = name;
        rocqRecorder.start(stmt, name, sortStore);
        ui.recordingActive = true;
    }

    function byLabel(target: Drawing, label: string): Artefact {
        const art = target.getArtefacts().find(a => String(a.data.label) === label);
        if (!art) throw new Error(`No artefact labelled '${label}'.`);
        return art;
    }

    // A statement with only a root layer, so proving/solving logic never turns
    // an undo into the final proof-closing step.
    function buildPlainStatement(): Drawing {
        const stmt = getDrawing();
        const v0 = makeVertex(stmt, 'v0');
        const v1 = makeVertex(stmt, 'v1');
        const v2 = makeVertex(stmt, 'v2');
        makeEdge(stmt, 'e1', v0, v1);
        makeEdge(stmt, 'e2', v1, v2);
        return stmt;
    }

    function buildSecondOrderRule(): void {
        const rule = new Drawing(sortStore);
        const v0 = makeVertex(rule, 'rv0');
        const v1 = makeVertex(rule, 'rv1');
        const re = makeEdge(rule, 're', v0, v1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.newArtefact('category.isMono', { arrow: re }, {}, 'conclusion');
        ['Premise A', 'Premise B'].forEach((name, i) => {
            const premiseId = `premise-${i}`;
            rule.addLayer(premiseId, name, 'root');
            const pv = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: `pv${i}` }, premiseId);
            const childId = `premise-${i}-child`;
            rule.addLayer(childId, `${name} Child`, premiseId);
            makeEdge(rule, `pc${i}`, pv, v0, childId);
        });
        rule.setIsRule(true);
        drawingStore.addDrawing('SO', rule, 'category');
    }

    function buildGoalHost(): Drawing {
        const host = new Drawing(sortStore);
        const a = makeVertex(host, 'a');
        const b = makeVertex(host, 'b');
        makeEdge(host, 'g', a, b);
        host.addLayer('conc', 'Conclusion', 'root');
        makeEdge(host, 'reverse', b, a, 'conc');
        drawingStore.addDrawing('Host', host, 'category');
        return host;
    }

    it('undoes a rule application and rewinds the recording', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule, 'category');
        const stmt = buildPlainStatement();
        startRecording(stmt);

        const before = stmt.getArtefacts().length;
        applyRuleAt('CompRule', 0);
        expect(stmt.getArtefacts().length).toBe(before + 1);
        expect(canUndoProofStep()).toBe(true);

        expect(undoProofStep()).toBe(true);
        expect(stmt.getArtefacts().length).toBe(before);
        expect(canUndoProofStep()).toBe(false);

        // Re-applying records exactly one step: the undone one is gone from the
        // recorder's trace as well as from the drawing.
        applyRuleAt('CompRule', 0);
        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.map(step => step.kind)).toEqual(['ruleApply']);
    });

    it('removes the derived drawings a second-order rule added', () => {
        buildGoalHost();
        buildSecondOrderRule();
        setActiveDrawing('Host');
        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);

        const before = new Set(drawingStore.getAllNames());
        applyRuleAt('SO', 0);
        const added = drawingStore.getAllNames().filter(name => !before.has(name));
        expect(added).toHaveLength(2);
        expect(ui.activeDrawingName).toBe('Host');

        expect(undoProofStep()).toBe(true);
        for (const name of added) {
            expect(drawingStore.getDrawing(name)).toBeUndefined();
        }
        expect(ui.activeDrawingName).toBe('Host');
        expect(drawingStore.getDrawing('Host')).toBeDefined();
    });

    it('undoes a merge and the names it rewrote', () => {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const first = makeEdge(stmt, 'f', a, b);
        const second = makeEdge(stmt, 'g', a, b);
        stmt.newEqualityArtefact([first, second], 'root');
        startRecording(stmt);

        startMergeMode(first);
        selectMergeArtefact(second);
        performMerge();
        expect(byLabel(stmt, 'f, g')).toBeDefined();
        expect(stmt.getArtefacts().some(art => String(art.data.label) === 'f')).toBe(false);

        expect(undoProofStep()).toBe(true);
        expect(byLabel(stmt, 'f')).toBeDefined();
        expect(byLabel(stmt, 'g')).toBeDefined();

        // The merge can be redone and is recorded once, not twice.
        startMergeMode(byLabel(stmt, 'f'));
        selectMergeArtefact(byLabel(stmt, 'g'));
        performMerge();
        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.filter(step => step.kind === 'merge')).toHaveLength(1);
    });

    it('undoes an artefact duplicate', () => {
        const stmt = getDrawing();
        makeVertex(stmt, 'a');
        const v = makeVertex(stmt, 'v');
        startRecording(stmt);

        const before = stmt.getArtefacts().length;
        startDuplicateArtefact(v);
        const created = createDraftArtefact();
        expect(created).not.toBeNull();
        // Duplicating an artefact also records an equality between the
        // original and its copy, so two artefacts are added.
        expect(stmt.getArtefacts().length).toBe(before + 2);

        expect(undoProofStep()).toBe(true);
        expect(stmt.getArtefacts().length).toBe(before);

        const again = byLabel(stmt, 'v');
        startDuplicateArtefact(again);
        createDraftArtefact();
        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.filter(step => step.kind === 'duplicate')).toHaveLength(1);
    });

    it('coalesces repeated data edits into one undo step', () => {
        const stmt = buildPlainStatement();
        startRecording(stmt);

        setArtefactDataField(byLabel(stmt, 'v0'), 'position', [10, 20]);
        setArtefactDataField(byLabel(stmt, 'v0'), 'position', [30, 40]);
        setArtefactDataField(byLabel(stmt, 'v0'), 'position', [50, 60]);
        expect(canUndoProofStep()).toBe(true);

        expect(undoProofStep()).toBe(true);
        expect(byLabel(stmt, 'v0').data.position).toEqual([0, 0]);
        expect(canUndoProofStep()).toBe(false);

        setInspectedLabel(byLabel(stmt, 'v0'), 'renamed');
        expect(byLabel(stmt, 'renamed')).toBeDefined();
        expect(undoProofStep()).toBe(true);
        expect(byLabel(stmt, 'v0')).toBeDefined();
    });

    it('undoes a whole automatic equality-rule pass at once', () => {
        drawingStore.addDrawing('EqEnds', buildEdgeEndpointEqualityRule(), 'category');
        const stmt = buildPlainStatement();
        startRecording(stmt);

        toggleAutoApplyEqualityRules();
        const equalities = () => stmt.getArtefacts().filter(art => art.sortName === 'Equality');
        expect(equalities()).toHaveLength(1);
        expect(canUndoProofStep()).toBe(true);

        expect(undoProofStep()).toBe(true);
        expect(equalities()).toHaveLength(0);
        expect(canUndoProofStep()).toBe(false);
    });

    it('undoes the automatic navigation to the next subgoal', () => {
        const host = buildGoalHost();
        buildSecondOrderRule();
        const rev = new Drawing(sortStore);
        const rv0 = makeVertex(rev, 'rv0');
        const rv1 = makeVertex(rev, 'rv1');
        makeEdge(rev, 're', rv0, rv1);
        rev.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rev, 'rg', rv1, rv0, 'conclusion');
        rev.setIsRule(true);
        drawingStore.addDrawing('RevRule', rev, 'category');
        setActiveDrawing('Host');

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);
        applyRuleAt('SO', 0);
        const subgoals = drawingStore.getAllNames().filter(name => name.startsWith('Host > SO >'));
        expect(subgoals).toHaveLength(2);
        expect(ui.activeDrawingName).toBe('Host');
        const hostArtefactsAfterSO = host.getArtefacts().length;

        // Solving the main goal navigates to the first pending subgoal.
        applyRuleAt('RevRule', 0);
        expect(ui.activeDrawingName).toBe(subgoals[0]);
        expect(pendingProofCount()).toBe(2);

        expect(undoProofStep()).toBe(true);
        expect(ui.activeDrawingName).toBe('Host');
        expect(host.getArtefacts().length).toBe(hostArtefactsAfterSO);
        expect(pendingProofCount()).toBe(2);
    });

    it('keeps only the last five undo steps', () => {
        const stmt = getDrawing();
        const vertices = ['v0', 'v1', 'v2', 'v3', 'v4', 'v5'].map(label => makeVertex(stmt, label));
        startRecording(stmt);

        vertices.forEach((vertex, index) => {
            setArtefactDataField(vertex, 'position', [index + 1, index + 1]);
        });

        expect(undoProofStep()).toBe(true);
        expect(undoProofStep()).toBe(true);
        expect(undoProofStep()).toBe(true);
        expect(undoProofStep()).toBe(true);
        expect(undoProofStep()).toBe(true);
        expect(undoProofStep()).toBe(false);
        expect(canUndoProofStep()).toBe(false);

        const positions = new Map(stmt.getArtefacts()
            .filter(art => art.sortName === 'category.Vertex')
            .map(art => [String(art.data.label), art.data.position]));
        // The first edit falls outside the five-entry window and survives.
        expect(positions.get('v0')).toEqual([1, 1]);
        for (const label of ['v1', 'v2', 'v3', 'v4', 'v5']) {
            expect(positions.get(label)).toEqual([0, 0]);
        }
    });

    it('clears the history when proof recording is stopped', () => {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        makeEdge(stmt, 'g', a, b);
        stmt.addLayer('conc', 'Conclusion', 'root');
        makeEdge(stmt, 'c', a, b, 'conc');
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);
        setArtefactDataField(a, 'position', [9, 9]);
        expect(canUndoProofStep()).toBe(true);

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(false);
        expect(canUndoProofStep()).toBe(false);
        expect(undoProofStep()).toBe(false);
    });

    it('does not keep the final automatic proof-closing step', () => {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        makeEdge(stmt, 'g', a, b);
        stmt.addLayer('conc', 'Conclusion', 'root');
        makeEdge(stmt, 'c', a, b, 'conc');
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);
        setArtefactDataField(a, 'position', [9, 9]);
        expect(canUndoProofStep()).toBe(true);

        // The goal is already provable, so this closes the recording.
        recordProvableGoal();
        expect(rocqRecorder.isActive()).toBe(false);
        expect(canUndoProofStep()).toBe(false);
    });
});
