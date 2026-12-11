import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SvelteSet } from 'svelte/reactivity';
import { Artefact, Drawing, DrawingStore, getFirstOrderStatementChildLayer } from '../../index.svelte.ts';
import { registerDefaultSorts } from '../../test-support/buildDemo';
import { buildSecondOrderRule, makeDrawing, makeEdge, makeVertex } from '../../test-support/helpers';
import { exportHrx } from '../../hrx/export';
import { loadHrxArchive } from '../../hrx/load';
import { sortStore, drawingStore, getDrawing, rocqRecorder, ui } from './state.svelte.ts';
import {
    deleteSelectedDrawings,
    getSelectedDrawingNames,
    renameDrawingName,
    syncProvedStatus,
    splitFirstOrderRecording,
    isCompleteProofScript,
    openProofEditor,
    closeProofEditor,
    updateDrawingProof,
    removeDrawingProofs,
    suggestAdmittedProof,
    toggleProofRecording,
    closeCodeExport,
    setActiveDrawing,
    pendingProofCount,
    unmarkInvalidRules,
    setDrawingReversible,
    clearWorkspace
} from './drawings';
import { applyRuleAt } from './rules';

describe('export selection bookkeeping', () => {
    beforeEach(() => {
        getDrawing().clear(false);
        drawingStore.clear();
        drawingStore.addDrawing('Initial Drawing', new Drawing(sortStore), 'category');
        drawingStore.addDrawing('Rule Drawing Demo', new Drawing(sortStore), 'category');
        ui.exportSelection = new SvelteSet(['Initial Drawing', 'Rule Drawing Demo']);
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.exportSelection = new SvelteSet();
    });

    it('removes deleted drawing names from the export selection', () => {
        deleteSelectedDrawings(['Initial Drawing']);
        expect(ui.exportSelection).toEqual(new Set(['Rule Drawing Demo']));
        const names = getSelectedDrawingNames();
        expect(names).toEqual(['Rule Drawing Demo']);
        expect(() => drawingStore.exportDrawingsJSON(names)).not.toThrow();
    });

    it('migrates the export selection across a rename', () => {
        renameDrawingName('Initial Drawing', 'Renamed Drawing');
        expect(ui.exportSelection).toEqual(new Set(['Renamed Drawing', 'Rule Drawing Demo']));
        expect(getSelectedDrawingNames()).toEqual(expect.arrayContaining(['Renamed Drawing', 'Rule Drawing Demo']));
    });

    it('filters stale names out of the export selection', () => {
        ui.exportSelection = new SvelteSet(['Initial Drawing', 'Ghost Drawing']);
        expect(getSelectedDrawingNames()).toEqual(['Initial Drawing']);
    });
});

describe('first-order statement proved status', () => {
    beforeEach(() => {
        getDrawing().clear(true);
        drawingStore.clear();
        registerDefaultSorts(sortStore, drawingStore);
        ui.activeDrawingName = null;
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.activeDrawingName = null;
    });

    function buildStatement(provable: boolean): void {
        const a = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        const b = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'b' }, 'root');
        if (provable) {
            getDrawing().newArtefact('category.Edge', { source: a, target: b }, { width: 2, bend: 0, label: 'g' }, 'root');
        }
        getDrawing().addLayer('goal', 'Goal', 'root');
        getDrawing().newArtefact('category.Edge', { source: a, target: b }, { width: 2, bend: 0, label: 'c' }, 'goal');
    }

    it('marks a provable first-order statement as proved', () => {
        buildStatement(true);
        drawingStore.addDrawing('Statement', getDrawing(), 'category');
        ui.activeDrawingName = 'Statement';
        syncProvedStatus();
        expect(drawingStore.getDrawing('Statement')?.proved).toBe(false || true);
    });

    it('clears a previously set proved flag when the statement is no longer provable', () => {
        buildStatement(false);
        drawingStore.addDrawing('Statement', getDrawing(), 'category');
        drawingStore.setDrawingProved('Statement', true);
        ui.activeDrawingName = 'Statement';
        syncProvedStatus();
        expect(drawingStore.getDrawing('Statement')?.proved).toBe(false);
    });

    it('handles an unsaved active drawing without crashing', () => {
        buildStatement(true);
        syncProvedStatus();
        expect(true).toBe(true);
    });

    it('records an exact proof to the rocq recorder when proved', () => {
        buildStatement(true);
        drawingStore.addDrawing('Statement', getDrawing(), 'category');
        ui.activeDrawingName = 'Statement';
        rocqRecorder.start(getDrawing(), 'Statement', sortStore);
        syncProvedStatus();
        const script = rocqRecorder.stop();
        expect(script).toContain('exact ');
    });
});

describe('setDrawingReversible', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
    });

    afterEach(() => {
        ui.activeDrawingName = null;
        ui.toasts = [];
    });

    it('marks a valid second-order rule reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule(), 'category');
        setDrawingReversible('SO', true);
        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(true);
        expect(ui.toasts).toEqual([]);
    });

    it('pushes an error toast and leaves the flag unset for a first-order rule', () => {
        const rule = makeDrawing();
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('FO', rule, 'category');

        setDrawingReversible('FO', true);

        expect(drawingStore.getDrawing('FO')!.drawing.isReversible).toBe(false);
        expect(ui.toasts).toHaveLength(1);
        expect(ui.toasts[0].kind).toBe('error');
    });

    it('pushes an error toast for an unknown drawing', () => {
        setDrawingReversible('Missing', true);
        expect(ui.toasts).toHaveLength(1);
        expect(ui.toasts[0].kind).toBe('error');
    });

    it('can be toggled back off', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule(), 'category');
        setDrawingReversible('SO', true);
        setDrawingReversible('SO', false);
        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(false);
    });
});

describe('rocq recording proof attachment', () => {
    beforeEach(() => {
        getDrawing().clear(true);
        drawingStore.clear();
        registerDefaultSorts(sortStore, drawingStore);
        ui.activeDrawingName = null;
        ui.exportSelection = new SvelteSet();
        closeCodeExport();
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.activeDrawingName = null;
        ui.exportTarget = 'rocq';
        ui.exportSelection = new SvelteSet();
        closeCodeExport();
        if (rocqRecorder.isActive()) {
            rocqRecorder.stop();
        }
    });

    function buildStatement(): Drawing {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        makeEdge(stmt, 'g', a, b);
        stmt.addLayer('conc', 'Conclusion', 'root');
        makeEdge(stmt, 'c', a, b, 'conc');
        return stmt;
    }

    it('renames the working drawing to "(proof)" and adds a first-order rule clone carrying the proof', () => {
        const stmt = buildStatement();
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';
        ui.exportSelection = new SvelteSet(['Statement']);

        const snapshot = DrawingStore.cloneDrawing(stmt, sortStore);
        const script = 'Lemma Statement_rule : Type.\\nintros_sigma ().\\nAbort.\\n';
        const { proofName } = splitFirstOrderRecording('Statement', snapshot, script);

        expect(proofName).toBe('Statement (proof)');
        expect(drawingStore.getDrawing('Statement (proof)')?.drawing).toBe(stmt);
        const rule = drawingStore.getDrawing('Statement');
        expect(rule?.drawing).toBe(snapshot);
        expect(rule!.drawing.isRule).toBe(true);
        expect(rule!.drawing.rocqProof).toBe(script);
        expect(getFirstOrderStatementChildLayer(rule!.drawing)).not.toBeNull();
        expect(ui.activeDrawingName).toBe('Statement (proof)');
        expect(ui.exportSelection.has('Statement (proof)')).toBe(true);
        expect(ui.exportSelection.has('Statement')).toBe(false);
    });

    it('auto-uniquifies the proof working name on collision', () => {
        const stmt = buildStatement();
        drawingStore.addDrawing('Statement', stmt, 'category');
        const snapshot = DrawingStore.cloneDrawing(stmt, sortStore);
        drawingStore.addDrawing('Statement (proof)', new Drawing(sortStore), 'category');

        const { proofName } = splitFirstOrderRecording('Statement', snapshot, 'Lemma Statement_rule : True.\\nexact I.\\nQed.\\n');
        expect(proofName).toBe('Statement (proof) (2)');
        expect(drawingStore.getDrawing('Statement')?.drawing).toBe(snapshot);
        expect(drawingStore.getDrawing('Statement (proof) (2)')?.drawing).toBe(stmt);
    });

    it('isCompleteProofScript recognizes only scripts closed by Qed', () => {
        expect(isCompleteProofScript('Lemma x : True.\nexact I.\nQed.\n')).toBe(true);
        expect(isCompleteProofScript('Lemma x : True.\nadmit.\nAdmitted.\n')).toBe(false);
        expect(isCompleteProofScript(null)).toBe(false);
    });

    it('rejects a snapshot that is not a first-order statement', () => {
        const nonStatement = new Drawing(sortStore);
        makeVertex(nonStatement, 'x');
        makeVertex(nonStatement, 'y');
        drawingStore.addDrawing('NotStatement', nonStatement, 'category');

        const snapshot = DrawingStore.cloneDrawing(nonStatement, sortStore);
        expect(() => splitFirstOrderRecording('NotStatement', snapshot, 'script')).toThrow(/not a first-order statement/);
    });

    it('rejects a recording whose drawing is no longer in the store', () => {
        const stmt = buildStatement();
        const snapshot = DrawingStore.cloneDrawing(stmt, sortStore);
        expect(() => splitFirstOrderRecording('Missing', snapshot, 'script')).toThrow(/does not exist/);
    });

    it('round-trips the attached proof through HRX export and import', () => {
        const stmt = buildStatement();
        stmt.setIsRule(true);
        stmt.setRocqProof('Lemma Statement_rule : True.\nexact I.\nQed.\n');
        drawingStore.addDrawing('Statement', stmt, 'category');

        const hrx = exportHrx(['Statement'], sortStore, drawingStore);
        const freshStore = new DrawingStore();
        registerDefaultSorts(sortStore, freshStore);
        loadHrxArchive(hrx, sortStore, freshStore);

        const restored = freshStore.getDrawing('Statement');
        expect(restored?.drawing.rocqProof).toBe('Lemma Statement_rule : True.\nexact I.\nQed.\n');
        expect(restored?.drawing.isRule).toBe(true);
    });

    it('openProofEditor and closeProofEditor track the edited drawing in ui', () => {
        const stmt = buildStatement();
        drawingStore.addDrawing('Statement', stmt, 'category');

        openProofEditor('Statement');
        expect(ui.proofEditorName).toBe('Statement');
        closeProofEditor();
        expect(ui.proofEditorName).toBeNull();
        expect(ui.proofEditorRocqDraft).toBeNull();
    });

    it('openProofEditor with a draft prefills the editor without attaching', () => {
        const stmt = buildStatement();
        stmt.setRocqProof(null);
        drawingStore.addDrawing('Statement', stmt, 'category');

        openProofEditor('Statement', { rocq: 'draft script' });
        expect(ui.proofEditorName).toBe('Statement');
        expect(ui.proofEditorRocqDraft).toBe('draft script');
        expect(drawingStore.getDrawing('Statement')?.drawing.rocqProof).toBeNull();
        closeProofEditor();
    });

    it('updateDrawingProof replaces the attached proof', () => {
        const stmt = buildStatement();
        stmt.setRocqProof('old script');
        drawingStore.addDrawing('Statement', stmt, 'category');

        updateDrawingProof('Statement', 'rocq', 'new script');
        expect(ui.proofEditorName).toBeNull();
        expect(drawingStore.getDrawing('Statement')?.drawing.rocqProof).toBe('new script');
    });

    it('updateDrawingProof with an empty script clears the proof', () => {
        const stmt = buildStatement();
        stmt.setRocqProof('some script');
        drawingStore.addDrawing('Statement', stmt, 'category');

        updateDrawingProof('Statement', 'rocq', '   \n  ');
        expect(drawingStore.getDrawing('Statement')?.drawing.rocqProof).toBeNull();
    });

    it('updateDrawingProof reports a missing drawing', () => {
        updateDrawingProof('DoesNotExist', 'rocq', 'script');
        const toast = ui.toasts[ui.toasts.length - 1];
        expect(toast.kind).toBe('error');
        expect(String(toast.message)).toContain('does not exist');
        ui.toasts = [];
    });

    it('removeDrawingProofs clears the attached proof', () => {
        const stmt = buildStatement();
        stmt.setRocqProof('Lemma Statement_rule : True.\\nexact I.\\nQed.');
        drawingStore.addDrawing('Statement', stmt, 'category');

        removeDrawingProofs('Statement');
        expect(drawingStore.getDrawing('Statement')?.drawing.rocqProof).toBeNull();
    });

    it('suggestAdmittedProof opens the editor with a generated admitted draft without attaching it', () => {
        const stmt = buildStatement();
        stmt.setRocqProof(null);
        drawingStore.addDrawing('Statement', stmt, 'category');

        suggestAdmittedProof('Statement');

        expect(ui.proofEditorName).toBe('Statement');
        const rocqDraft = ui.proofEditorRocqDraft;
        expect(rocqDraft).toContain('Lemma Statement_rule :');
        expect(rocqDraft).toContain('admit.');
        expect(rocqDraft).toContain('Admitted.');
        expect(drawingStore.getDrawing('Statement')?.drawing.rocqProof).toBeNull();
        closeProofEditor();
    });

    it('suggestAdmittedProof reports a missing drawing', () => {
        suggestAdmittedProof('DoesNotExist');
        const toast = ui.toasts[ui.toasts.length - 1];
        expect(toast.kind).toBe('error');
        expect(String(toast.message)).toContain('does not exist');
        ui.toasts = [];
    });

    it('toggleProofRecording records and opens the proof export window with the Rocq proof', () => {
        const stmt = buildStatement();
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);
        // Solving the main goal with no subgoal pending stops the recording by
        // itself and opens the export window, so no manual stop is needed.
        syncProvedStatus();
        expect(rocqRecorder.isActive()).toBe(false);

        const rule = drawingStore.getDrawing('Statement');
        expect(rule?.drawing.isRule).toBe(true);
        expect(rule!.drawing.rocqProof).not.toBeNull();
        expect(rule!.drawing.rocqProof).toContain('Lemma Statement_rule :');
        expect(rule!.drawing.proofTrace).not.toBeNull();
        expect(rule!.drawing.proofTrace!.steps.map(step => step.kind)).toContain('prove');
        // The proof closed with Qed., so the proof working drawing is removed.
        expect(drawingStore.getDrawing('Statement (proof)')).toBeUndefined();
        expect(ui.activeDrawingName).toBe('Statement');
        expect(getDrawing()).toBe(rule!.drawing);

        expect(ui.proofEditorName).toBeNull();
        expect(ui.codeExport?.names).toEqual(['Statement']);
        expect(ui.codeExport?.rocq).toContain('Lemma Statement_rule :');
        expect(ui.exportSelection.has('Statement')).toBe(true);
        closeCodeExport();
    });

    it('discards a recording whose drawing stopped being a first-order statement', () => {
        const stmt = buildStatement();
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);

        // Break the first-order shape mid-recording by adding a second child of
        // the root layer.
        stmt.addLayer('extra', 'Extra', 'root');

        toggleProofRecording();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.recordingActive).toBe(false);
        expect(ui.codeExport).toBeNull();
        expect(ui.exportSelection.size).toBe(0);
        // Nothing was attached: the drawing keeps its name and is not a rule.
        expect(drawingStore.getDrawing('Statement')?.drawing).toBe(stmt);
        expect(stmt.isRule).toBe(false);
        const toast = ui.toasts[ui.toasts.length - 1];
        expect(toast.kind).toBe('error');
        expect(String(toast.message)).toContain('no longer a first-order statement');
        ui.toasts = [];
    });

    it('refuses to start proof recording when the drawing is not a first-order statement', () => {
        buildStatement();
        getDrawing().addLayer('extra', 'Extra', 'root');
        drawingStore.addDrawing('NotStatement', getDrawing(), 'category');
        ui.activeDrawingName = 'NotStatement';

        toggleProofRecording();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.recordingActive).toBe(false);
        const toast = ui.toasts[ui.toasts.length - 1];
        expect(toast.kind).toBe('error');
        expect(String(toast.message)).toContain('not a first-order statement');
        ui.toasts = [];
    });
});

describe('proof recording subgoal navigation', () => {
    beforeEach(() => {
        getDrawing().clear(true);
        drawingStore.clear();
        registerDefaultSorts(sortStore, drawingStore);
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        ui.exportSelection = new SvelteSet();
        closeProofEditor();
        closeCodeExport();
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        ui.exportSelection = new SvelteSet();
        closeProofEditor();
        closeCodeExport();
        if (rocqRecorder.isActive()) {
            rocqRecorder.stop();
        }
    });

    // A host whose goal is NOT reachable from the rule's conclusion (it asks for
    // the reverse edge), so the main goal stays open and the subgoals alone drive
    // the recording.
    function buildHost(): Drawing {
        const host = new Drawing(sortStore);
        const a = makeVertex(host, 'a');
        const b = makeVertex(host, 'b');
        makeEdge(host, 'g', a, b);
        host.addLayer('conc', 'Conclusion', 'root');
        makeEdge(host, 'reverse', b, a, 'conc');
        return host;
    }

    function buildSolvableStatement(name: string): Drawing {
        const stmt = new Drawing(sortStore);
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        makeEdge(stmt, 'g', a, b);
        stmt.addLayer('conc', 'Conclusion', 'root');
        makeEdge(stmt, 'c', a, b, 'conc');
        drawingStore.addDrawing(name, stmt, 'category');
        return stmt;
    }

    // A second-order rule with one premise layer per name. Its conclusion is an
    // `isMono` the host does not already have, so the application is neither
    // redundant nor a no-op and survives the store's default filters. Each
    // premise goal demands an edge its premise layer does not supply, so every
    // derived subgoal starts unproved; `solvablePremises` instead puts that edge
    // in the premise layer, making each derived subgoal provable on load.
    function buildSubgoalSecondOrderRule(premiseNames: string[], solvablePremises = false): Drawing {
        const rule = new Drawing(sortStore);
        const v0 = makeVertex(rule, 'rv0');
        const v1 = makeVertex(rule, 'rv1');
        const re = makeEdge(rule, 're', v0, v1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.newArtefact('category.isMono', { arrow: re }, {}, 'conclusion');
        premiseNames.forEach((name, i) => {
            const premiseId = `premise-${i}`;
            rule.addLayer(premiseId, name, 'root');
            const pv = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: `pv${i}` }, premiseId);
            if (solvablePremises) {
                makeEdge(rule, `pce${i}`, pv, v0, premiseId);
            }
            const childId = `premise-${i}-child`;
            rule.addLayer(childId, `${name} Child`, premiseId);
            makeEdge(rule, `pc${i}`, pv, v0, childId);
        });
        rule.setIsRule(true);
        drawingStore.addDrawing('SO', rule, 'category');
        return rule;
    }

    function byLabel(drawing: Drawing, label: string): Artefact {
        const art = drawing.getArtefacts().find(a => String(a.data.label) === label);
        if (!art) {
            throw new Error(`No artefact labelled '${label}'.`);
        }
        return art;
    }

    function startRecording(): void {
        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);
    }

    // Apply the rule and return the derived subgoal drawing names in
    // registration order.
    function applyRule(): string[] {
        const before = new Set(drawingStore.getAllNames());
        applyRuleAt('SO', 0);
        return drawingStore.getAllNames().filter(n => !before.has(n));
    }

    function goalLayerOfCurrentDrawing() {
        return getFirstOrderStatementChildLayer(getDrawing());
    }

    // Discharge the active subgoal. A derived subgoal is a flat two-layer
    // drawing: the copied host context and the instantiated premise share the
    // root layer, and the "Goal" child layer is what has to be proved. When the
    // goal is not yet reachable, supply the edge it asks for in the root layer.
    function solveCurrentSubgoal(): void {
        const goal = goalLayerOfCurrentDrawing();
        expect(goal).not.toBeNull();
        if (getDrawing().checkLayerProvable(goal!.id).provable === false) {
            getDrawing().newArtefact(
                'category.Edge',
                { source: byLabel(getDrawing(), 'pv0'), target: byLabel(getDrawing(), 'a') },
                { width: 2, bend: 0, label: 'supplied' },
                'root'
            );
            expect(getDrawing().checkLayerProvable(goal!.id).provable).toBe(true);
        }
        syncProvedStatus();
    }

    it('loads the next pending subgoal as soon as a subgoal is solved', () => {
        drawingStore.addDrawing('Host', buildHost(), 'category');
        buildSubgoalSecondOrderRule(['Premise A', 'Premise B']);
        setActiveDrawing('Host');

        startRecording();
        const [subA, subB] = applyRule();
        expect(subA).toBe('Host > SO > Premise A');
        expect(subB).toBe('Host > SO > Premise B');
        expect(ui.activeDrawingName).toBe('Host');

        setActiveDrawing(subA);
        solveCurrentSubgoal();

        expect(ui.activeDrawingName).toBe(subB);
        expect(rocqRecorder.isActive()).toBe(true);
        expect(pendingProofCount()).toBe(1);
    });

    it('stops the recording and opens the export window when the last subgoal is solved', () => {
        const host = buildHost();
        drawingStore.addDrawing('Host', host, 'category');
        buildSubgoalSecondOrderRule(['Premise A']);
        setActiveDrawing('Host');

        startRecording();
        const [subA] = applyRule();

        setActiveDrawing(subA);
        solveCurrentSubgoal();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.recordingActive).toBe(false);
        expect(ui.codeExport?.names).toEqual(['SO', 'Host']);
        expect(ui.codeExport?.rocq).toContain('Parameter SO_rule :');
        expect(ui.exportSelection.has('SO')).toBe(true);
        expect(ui.exportSelection.has('Host')).toBe(true);
        const rule = drawingStore.getDrawing('Host');
        expect(rule?.drawing.isRule).toBe(true);
        // The solved subgoal is inlined as a complete proof (no `admit.`); the
        // still-open main goal is what leaves the lemma admitted.
        expect(rule!.drawing.rocqProof).toContain('destruct_sigma (@SO_rule a b g _)');
        expect(rule!.drawing.rocqProof).toContain('exact supplied.');
        expect(rule!.drawing.rocqProof).toContain('Admitted.');
        expect(drawingStore.getDrawing('Host (proof)')?.drawing).toBe(host);
    });

    it('removes the whole proof tree once every goal of a recording closes', () => {
        const host = buildHost();
        drawingStore.addDrawing('Host', host, 'category');
        buildSubgoalSecondOrderRule(['Premise A', 'Premise B'], true);
        setActiveDrawing('Host');

        startRecording();
        const [subA, subB] = applyRule();
        expect(drawingStore.getDrawing(subA)).toBeDefined();
        expect(drawingStore.getDrawing(subB)).toBeDefined();

        // Solve the main goal too, so the recorded script closes with Qed. The
        // two derived subgoals are provable on load and are discharged as the
        // recorder walks through them.
        const goal = goalLayerOfCurrentDrawing()!;
        host.newArtefact(
            'category.Edge',
            { source: byLabel(host, 'b'), target: byLabel(host, 'a') },
            { width: 2, bend: 0, label: 'back' },
            'root'
        );
        expect(host.checkLayerProvable(goal.id).provable).toBe(true);
        syncProvedStatus();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.activeDrawingName).toBe('Host');
        const rule = drawingStore.getDrawing('Host');
        expect(rule!.drawing.rocqProof).toContain('Qed.');
        expect(rule!.drawing.rocqProof).not.toContain('Admitted.');
        expect(drawingStore.getDrawing('Host (proof)')).toBeUndefined();
        expect(drawingStore.getDrawing(subA)).toBeUndefined();
        expect(drawingStore.getDrawing(subB)).toBeUndefined();
        expect(ui.exportSelection.has('Host')).toBe(true);
        expect(ui.exportSelection.has('Host (proof)')).toBe(false);
    });

    it('solving the main goal with a pending subgoal loads that subgoal instead of stopping', () => {
        const host = buildHost();
        drawingStore.addDrawing('Host', host, 'category');
        buildSubgoalSecondOrderRule(['Premise A']);
        setActiveDrawing('Host');

        startRecording();
        const [subA] = applyRule();
        expect(rocqRecorder.isActive()).toBe(true);

        // Satisfy the main goal: it asks for the reverse edge, which the rule's
        // conclusion does not supply.
        const goal = goalLayerOfCurrentDrawing()!;
        host.newArtefact('category.Edge', { source: byLabel(host, 'b'), target: byLabel(host, 'a') }, { width: 2, bend: 0, label: 'back' }, 'root');
        expect(host.checkLayerProvable(goal.id).provable).toBe(true);

        syncProvedStatus();

        expect(rocqRecorder.isActive()).toBe(true);
        expect(ui.activeDrawingName).toBe(subA);
        expect(pendingProofCount()).toBe(1);
    });

    it('solving the main goal with no subgoal pending stops the recording and opens the export window', () => {
        const stmt = buildSolvableStatement('Statement');
        setActiveDrawing('Statement');

        startRecording();
        const goal = goalLayerOfCurrentDrawing()!;
        expect(stmt.checkLayerProvable(goal.id).provable).toBe(true);

        syncProvedStatus();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.recordingActive).toBe(false);
        expect(ui.codeExport?.names).toEqual(['Statement']);
        expect(ui.exportSelection.has('Statement')).toBe(true);
        const rule = drawingStore.getDrawing('Statement');
        expect(rule?.drawing.isRule).toBe(true);
        // The main goal is closed too, so the script ends with `Qed.`.
        expect(rule!.drawing.rocqProof).toContain('Qed.');
        expect(rule!.drawing.rocqProof).not.toContain('Admitted.');
        expect(drawingStore.getDrawing('Statement (proof)')).toBeUndefined();
        expect(ui.activeDrawingName).toBe('Statement');
    });

    it('a rule application that solves the main goal with no subgoal pending stops the recording', () => {
        const host = buildHost();
        drawingStore.addDrawing('Host', host, 'category');
        // A first-order rule whose conclusion is the reverse edge the host goal
        // asks for: applying it solves the main goal outright.
        const rule = new Drawing(sortStore);
        const v0 = makeVertex(rule, 'rv0');
        const v1 = makeVertex(rule, 'rv1');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'rce', v1, v0, 'conclusion');
        rule.setIsRule(true);
        drawingStore.addDrawing('FO', rule, 'category');
        setActiveDrawing('Host');

        startRecording();
        expect(rocqRecorder.isActive()).toBe(true);
        applyRuleAt('FO', 0);

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.codeExport?.names).toEqual(['FO', 'Host']);
        expect(ui.exportSelection.has('FO')).toBe(true);
    });

    it('re-solving an already solved subgoal does not skip the queue', () => {
        drawingStore.addDrawing('Host', buildHost(), 'category');
        buildSubgoalSecondOrderRule(['Premise A', 'Premise B']);
        setActiveDrawing('Host');

        startRecording();
        const [subA, subB] = applyRule();

        setActiveDrawing(subA);
        solveCurrentSubgoal();
        expect(ui.activeDrawingName).toBe(subB);

        setActiveDrawing(subA);
        syncProvedStatus();
        expect(ui.activeDrawingName).toBe(subA);
        expect(rocqRecorder.isActive()).toBe(true);
        expect(pendingProofCount()).toBe(1);
    });

    it('chains through a subgoal that is already provable when it is loaded', () => {
        drawingStore.addDrawing('Host', buildHost(), 'category');
        buildSubgoalSecondOrderRule(['Premise A', 'Premise B'], true);
        setActiveDrawing('Host');

        startRecording();
        const [subA, subB] = applyRule();
        expect(subA).not.toBe(subB);

        // Both derived subgoals are provable as they are loaded, so the walk
        // must pass through A, discharge it, pass through B and then stop.
        setActiveDrawing(subA);
        solveCurrentSubgoal();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.codeExport?.names).toEqual(['SO', 'Host']);
    });

    it('proving an unregistered drawing advances nothing while recording is on', () => {
        drawingStore.addDrawing('Host', buildHost(), 'category');
        buildSolvableStatement('Other');
        buildSubgoalSecondOrderRule(['Premise A', 'Premise B']);
        setActiveDrawing('Host');

        startRecording();
        const [subA] = applyRule();

        setActiveDrawing('Other');
        syncProvedStatus();

        expect(ui.activeDrawingName).toBe('Other');
        expect(rocqRecorder.isActive()).toBe(true);
        // Both subgoals are still untouched.
        expect(pendingProofCount()).toBe(2);
        expect(drawingStore.getDrawing(subA)).toBeDefined();
    });

    it('proving a goal with no recording running advances nothing', () => {
        drawingStore.addDrawing('Host', buildHost(), 'category');
        setActiveDrawing('Host');
        expect(rocqRecorder.isActive()).toBe(false);

        expect(() => syncProvedStatus()).not.toThrow();
        expect(ui.activeDrawingName).toBe('Host');
        expect(ui.proofEditorName).toBeNull();
    });
});

describe('auto-unmark invalid rules', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
    });

    afterEach(() => {
        ui.activeDrawingName = null;
        ui.toasts = [];
    });

    it('unmarks a marked rule that becomes structurally invalid and pushes a toast', () => {
        const rule = makeDrawing();
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('ValidRule', rule, 'category');
        expect(rule.isRule).toBe(true);

        rule.addLayer('extra', 'Extra', null);
        expect(rule.checkRuleConditions().isRule).toBe(false);

        unmarkInvalidRules();

        expect(rule.isRule).toBe(false);
        expect(ui.toasts).toHaveLength(1);
        expect(ui.toasts[0].kind).toBe('info');
        expect(ui.toasts[0].message).toContain("'ValidRule'");
    });

    it('leaves a valid rule marked and pushes no toast', () => {
        const rule = makeDrawing();
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('ValidRule', rule, 'category');

        unmarkInvalidRules();

        expect(rule.isRule).toBe(true);
        expect(ui.toasts).toHaveLength(0);
    });
});

describe('unmarkInvalidRules clears a broken reversible flag', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
    });

    afterEach(() => {
        ui.toasts = [];
    });

    it('unmarks reversible when the rule structurally degrades to first-order', () => {
        const rule = buildSecondOrderRule();
        drawingStore.addDrawing('SO', rule, 'category');
        setDrawingReversible('SO', true);

        // Remove the premise layer: the rule keeps exactly one childless
        // conclusion layer, so it stays a valid (now first-order) rule, but it
        // can no longer generate a reverse rule for any premise.
        rule.removeLayer('premise-a');
        expect(rule.checkRuleConditions().isRule).toBe(true);

        unmarkInvalidRules();

        expect(rule.isRule).toBe(true);
        expect(rule.isReversible).toBe(false);
        expect(ui.toasts.some(t => t.kind === 'info' && t.message.includes("'SO'"))).toBe(true);
    });
});

describe('clearWorkspace', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore, drawingStore);
        getDrawing().clear(true);
        drawingStore.clear();
        registerDefaultSorts(sortStore, drawingStore);
        drawingStore.addDrawing('Statement', getDrawing(), 'category');
        ui.activeDrawingName = 'Statement';
        ui.exportSelection = new SvelteSet(['Statement']);
        ui.selectedStructure = 'category';
        ui.toasts = [];
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.activeDrawingName = null;
        ui.exportSelection = new SvelteSet();
        ui.selectedStructure = null;
        ui.toasts = [];
    });

    it('does nothing when the confirmation is cancelled', () => {
        vi.stubGlobal('confirm', () => false);
        const before = getDrawing();

        clearWorkspace();

        expect(getDrawing()).toBe(before);
        expect(drawingStore.getAllNames()).toEqual(['Statement']);
        expect(sortStore.getSort('category.Vertex')).toBeDefined();
        expect(ui.activeDrawingName).toBe('Statement');
    });

    it('removes every drawing, structure, and non-built-in sort', () => {
        clearWorkspace();

        expect(drawingStore.getAllNames()).toEqual([]);
        expect(drawingStore.getStructures()).toEqual([]);
        expect(sortStore.getAllSorts().map(sort => sort.name)).toEqual(['Equality']);
        expect(ui.activeDrawingName).toBeNull();
        expect(ui.exportSelection.size).toBe(0);
        expect(ui.selectedStructure).toBeNull();
        const toast = ui.toasts[ui.toasts.length - 1];
        expect(toast?.kind).toBe('info');
        expect(String(toast?.message)).toContain('Workspace cleared');
    });

    it('leaves a fresh empty drawing on the canvas', () => {
        const before = getDrawing();

        clearWorkspace();

        expect(getDrawing()).not.toBe(before);
        expect(getDrawing().getAllLayers().map(layer => layer.id)).toEqual(['root']);
        expect(getDrawing().getArtefacts()).toEqual([]);
    });

    it('abandons an active recording instead of saving its proof', () => {
        rocqRecorder.start(getDrawing(), 'Statement', sortStore);
        ui.recordingActive = true;
        expect(rocqRecorder.isActive()).toBe(true);

        clearWorkspace();

        expect(rocqRecorder.isActive()).toBe(false);
        expect(ui.recordingActive).toBe(false);
        expect(drawingStore.getDrawing('Statement (proof)')).toBeUndefined();
        expect(drawingStore.getAllNames()).toEqual([]);
    });
});
