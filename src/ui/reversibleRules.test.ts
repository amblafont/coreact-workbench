import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDrawing, drawingStore, ui, sortStore, rocqRecorder, toggleProofRecording, computeRuleApplications, applyRuleAt, setActiveDrawing, setDrawingReversible, matchingRuleNames, unmarkInvalidRules } from './store.svelte.ts';
import { reverseRuleEntryName, type Drawing } from '../index.svelte.ts';
import { registerDefaultSorts } from '../demo/buildDemo';
import { buildSecondOrderRule, makeDrawing, makeVertex, makeEdge } from '../demo/helpers';

// Builds the host directly on the live canvas drawing (`getDrawing()`), the
// only drawing `computeRuleMatches` matches rules against, with a root layer
// matching buildSecondOrderRule()'s generated reverse rule for 'Premise A':
// the merged root pattern (sv0, sv1, sv2, sf, sg, sh, isMono(sf)) plus a free
// vertex standing in for the premise's own 'sdv'.
function buildReverseHost(): Drawing {
    const host = getDrawing();
    // A child layer makes the host a first-order-statement shape, so the
    // proof recorder can start on it; it is otherwise unused by matching.
    host.addLayer('goal', 'Goal', 'root');
    const v0 = makeVertex(host, 'v0');
    const v1 = makeVertex(host, 'v1');
    const v2 = makeVertex(host, 'v2');
    makeEdge(host, 'f', v0, v1);
    makeEdge(host, 'g', v1, v2);
    makeEdge(host, 'h', v0, v2);
    const f = host.getArtefacts().find(a => a.data.label === 'f')!;
    host.newArtefact('isMono', { arrow: f }, {}, 'root');
    const dv = makeVertex(host, 'dv');
    // Kept permanently unprovable (never asserted equal to anything), so the
    // recording started below stays open across the rule application in
    // tests that need it: an always-already-solved goal would auto-stop it.
    makeEdge(host, 'goal-edge', dv, v0, 'goal');
    return host;
}

describe('setDrawingReversible', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
    });

    it('marks a valid second-order rule reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        setDrawingReversible('SO', true);
        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(true);
        expect(ui.toasts).toEqual([]);
    });

    it('pushes an error toast and leaves the flag unset for a first-order rule', () => {
        const rule = makeDrawing();
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('FO', rule);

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
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        setDrawingReversible('SO', true);
        setDrawingReversible('SO', false);
        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(false);
    });
});

describe('implicit reverse rule application', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
        ui.ruleNameFilter = '*';
        ui.computedRuleNameFilter = '*';
        ui.filterRedundantMatches = false;
        ui.filterNoProgressMatches = false;
        ui.filterSolvesGoalMatches = false;
    });

    afterEach(() => {
        ui.activeDrawingName = null;
        ui.toasts = [];
        ui.ruleNameFilter = '';
        ui.computedRuleNameFilter = '';
        ui.filterRedundantMatches = true;
        ui.filterNoProgressMatches = true;
    });

    it('does not surface a reverse entry when the rule is not reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        const host = buildReverseHost();
        drawingStore.addDrawing('Host', host);
        setActiveDrawing('Host');

        const names = computeRuleApplications().map(e => e.name);
        expect(names).not.toContain(reverseRuleEntryName('SO', 'Premise A'));
    });

    it('surfaces a virtual entry named after the premise layer once the rule is reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        setDrawingReversible('SO', true);
        const host = buildReverseHost();
        drawingStore.addDrawing('Host', host);
        setActiveDrawing('Host');

        const entries = computeRuleApplications();
        const reverseEntry = entries.find(e => e.name === reverseRuleEntryName('SO', 'Premise A'));
        expect(reverseEntry).toBeDefined();
        expect(reverseEntry!.isFirstOrder).toBe(true);
        expect(reverseEntry!.reverseOf).toEqual({ ruleName: 'SO', premiseName: 'Premise A' });
        expect(reverseEntry!.applications.length).toBeGreaterThan(0);
    });

    it('lists the virtual name in matchingRuleNames once reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        setDrawingReversible('SO', true);
        expect(matchingRuleNames('*')).toContain(reverseRuleEntryName('SO', 'Premise A'));
    });

    it('applies the reverse entry directly to the host, adding the premise goal artefact', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        setDrawingReversible('SO', true);
        const host = buildReverseHost();
        drawingStore.addDrawing('Host', host);
        setActiveDrawing('Host');

        const before = host.getArtefacts().filter(a => a.sortName === 'Edge').length;
        applyRuleAt(reverseRuleEntryName('SO', 'Premise A'), 0);
        const after = host.getArtefacts().filter(a => a.sortName === 'Edge').length;
        expect(after).toBe(before + 1);
    });

    it('records the application against the real rule name, not the virtual one', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        setDrawingReversible('SO', true);
        const host = buildReverseHost();
        drawingStore.addDrawing('Host', host);
        setActiveDrawing('Host');

        toggleProofRecording();
        expect(rocqRecorder.isActive()).toBe(true);

        applyRuleAt(reverseRuleEntryName('SO', 'Premise A'), 0);

        expect(rocqRecorder.getUsedRuleNames()).toEqual(['SO']);
        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps).toHaveLength(1);
        const step = trace.steps[0];
        if (step.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        expect(step.ruleName).toBe('SO');
        expect(step.reversePremiseName).toBe('Premise A');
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
        drawingStore.addDrawing('SO', rule);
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
