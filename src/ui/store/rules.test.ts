import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    Drawing,
    Artefact,
    reverseRuleEntryName,
    ruleCopyName
} from '../../index.svelte.ts';
import { registerDefaultSorts } from '../../demo/buildDemo';
import {
    buildComposableEdgesRule,
    buildEqualityOnlyRule,
    buildEdgeEndpointEqualityRule,
    buildIsMonoInChildLayerRule,
    buildNonInjectiveEqualityRule,
    buildFlexibleEqualityRule,
    buildChildEqRule,
    buildSecondOrderRule,
    makeDrawing,
    makeEdge,
    makeVertex
} from '../../demo/helpers';
import { loadHrxArchive } from '../../hrx/load.ts';
import { PROOF_TRACE_VERSION } from '../../proof_trace';
import {
    sortStore,
    drawingStore,
    getDrawing,
    rocqRecorder,
    ui
} from './state.svelte.ts';
import {
    setActiveDrawing,
    setDrawingReversible,
    toggleProofRecording
} from './drawings';
import {
    equalityChildren,
    onArtefactNodeClick,
    removeArtefactNode,
    toggleRuleFilterArtefact,
    toggleRuleFilterPicking,
    selectedRuleFilterArtefacts,
    clearRuleFilterArtefacts
} from './editing';
import {
    applyRuleAt,
    computeRuleApplications,
    computeRuleMatches,
    matchingRuleNames,
    ruleNameMatches,
    selectedStructureRuleNames,
    selectedStructureSortNames,
    setSelectedStructure,
    setRuleGroupExpanded,
    toggleAutoApplyEqualityRules,
    RULE_APPLICATION_GROUP_THRESHOLD,
    RULE_APPLICATION_PREVIEW_LIMIT
} from './rules';

describe('active drawing after rule application', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
    });

    afterEach(() => {
        ui.activeDrawingName = null;
    });

    it('mutates the stored active drawing when a rule is applied', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule);

        const v0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        getDrawing().newArtefact('Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e1' }, 'root');
        getDrawing().newArtefact('Edge', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root');

        drawingStore.addDrawing('HostDrawing', getDrawing());
        ui.activeDrawingName = 'HostDrawing';
        expect(drawingStore.getDrawing('HostDrawing')?.drawing.getArtefacts().length).toBe(5);

        applyRuleAt('CompRule', 0);

        expect(getDrawing().getArtefacts().length).toBe(6);
        const saved = drawingStore.getDrawing('HostDrawing');
        expect(saved).toBeDefined();
        expect(saved?.drawing.getArtefacts().length).toBe(6);
    });

    it('preserves parentName of the active drawing across a rule application', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule);

        const v0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        getDrawing().newArtefact('Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e1' }, 'root');
        getDrawing().newArtefact('Edge', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root');

        drawingStore.addDrawing('ChildDrawing', getDrawing());
        drawingStore.setDrawingParent('ChildDrawing', 'ParentDrawing');
        ui.activeDrawingName = 'ChildDrawing';

        expect(drawingStore.getDrawing('ChildDrawing')?.parentName).toBe('ParentDrawing');

        applyRuleAt('CompRule', 0);

        const saved = drawingStore.getDrawing('ChildDrawing');
        expect(saved?.parentName).toBe('ParentDrawing');
        expect(saved?.drawing.getArtefacts().length).toBe(6);
    });

    it('mutates the unsaved canvas when no active drawing is set', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule);

        const v0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        getDrawing().newArtefact('Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e1' }, 'root');
        getDrawing().newArtefact('Edge', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root');

        ui.activeDrawingName = null;

        expect(() => applyRuleAt('CompRule', 0)).not.toThrow();
        expect(getDrawing().getArtefacts().length).toBe(6);
        expect(drawingStore.getAllDrawings().map(d => d.name)).toEqual(['CompRule']);
    });
});

describe('goal solved toast on rule application', () => {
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

    it('pushes a success toast when the applied rule solves the goal', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        makeEdge(rule, 're1', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'rg', rv1, rv0, 'conclusion');
        rule.setIsRule(true);
        drawingStore.addDrawing('RevRule', rule);

        getDrawing().addLayer('goal', 'Goal', 'root');
        const hv0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'hv0' }, 'root');
        const hv1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'hv1' }, 'root');
        getDrawing().newArtefact('Edge', { source: hv0, target: hv1 }, { width: 2, bend: 0, label: 'he1' }, 'root');
        getDrawing().newArtefact('Edge', { source: hv1, target: hv0 }, { width: 2, bend: 0, label: 'hg' }, 'goal');

        drawingStore.addDrawing('Statement', getDrawing());
        ui.activeDrawingName = 'Statement';
        expect(getDrawing().checkLayerProvable('goal').provable).toBe(false);

        applyRuleAt('RevRule', 0);

        expect(ui.toasts.filter(t => t.kind === 'success').map(t => t.message)).toContain('Goal solved');
    });

    it('does not push a success toast when the goal was already proved', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule);

        getDrawing().addLayer('goal', 'Goal', 'root');
        const hv0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'hv0' }, 'root');
        const hv1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'hv1' }, 'root');
        const hv2 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'hv2' }, 'root');
        getDrawing().newArtefact('Edge', { source: hv0, target: hv1 }, { width: 2, bend: 0, label: 'he1' }, 'root');
        getDrawing().newArtefact('Edge', { source: hv1, target: hv2 }, { width: 2, bend: 0, label: 'he2' }, 'root');
        getDrawing().newArtefact('Edge', { source: hv0, target: hv2 }, { width: 2, bend: 0, label: 'he3' }, 'root');
        getDrawing().newArtefact('Edge', { source: hv0, target: hv2 }, { width: 2, bend: 0, label: 'hg' }, 'goal');

        drawingStore.addDrawing('Statement', getDrawing());
        ui.activeDrawingName = 'Statement';
        expect(getDrawing().checkLayerProvable('goal').provable).toBe(true);

        applyRuleAt('CompRule', 0);

        expect(ui.toasts.some(t => t.kind === 'success')).toBe(false);
    });

    it('does not push a success toast when the drawing has no goal', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule);

        const v0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        getDrawing().newArtefact('Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'he1' }, 'root');
        getDrawing().newArtefact('Edge', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'he2' }, 'root');

        drawingStore.addDrawing('Statement', getDrawing());
        ui.activeDrawingName = 'Statement';

        applyRuleAt('CompRule', 0);

        expect(ui.toasts.some(t => t.kind === 'success')).toBe(false);
    });

    it('clears ruleHoverArtefacts when applying a rule', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('CompRule', rule);

        const v0 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'v2' }, 'root');
        getDrawing().newArtefact('Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'he1' }, 'root');
        getDrawing().newArtefact('Edge', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'he2' }, 'root');

        drawingStore.addDrawing('Statement', getDrawing());
        ui.activeDrawingName = 'Statement';

        ui.ruleHoverArtefacts = new Set([v0, v1]);
        applyRuleAt('CompRule', 0);

        expect(ui.ruleHoverArtefacts).toBeNull();
    });
});

describe('auto-apply equality rules', () => {
    // A host made of a path v0 -e1-> v1 -e2-> v2: the equality rule of
    // `buildEqualityOnlyRule` matches it and asserts v0 = v1.
    function buildHostDrawing(): void {
        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        const v2 = makeVertex(getDrawing(), 'v2');
        makeEdge(getDrawing(), 'e1', v0, v1);
        makeEdge(getDrawing(), 'e2', v1, v2);
        drawingStore.addDrawing('Host', getDrawing());
        setActiveDrawing('Host');
    }

    function equalities(): Artefact[] {
        return getDrawing().getArtefacts().filter(a => a.sortName === 'Equality');
    }

    // A host with a single edge: too small for the three-vertex pattern of
    // `buildNonInjectiveEqualityRule` to match injectively.
    function buildShortHostDrawing(): void {
        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        makeEdge(getDrawing(), 'e1', v0, v1);
        drawingStore.addDrawing('Host', getDrawing());
        setActiveDrawing('Host');
    }

    // A host whose second edge starts at a vertex that is only provably equal to
    // the end of its first edge, so the path pattern of
    // `buildFlexibleEqualityRule` needs flexible matching.
    function buildDetourHostDrawing(): void {
        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        const v2 = makeVertex(getDrawing(), 'v2');
        const v3 = makeVertex(getDrawing(), 'v3');
        makeEdge(getDrawing(), 'h1', v0, v1);
        makeEdge(getDrawing(), 'h2', v3, v2);
        getDrawing().newEqualityArtefact([v1, v3], 'root');
        drawingStore.addDrawing('Host', getDrawing());
        setActiveDrawing('Host');
    }

    function equalityLabels(): string[] {
        return equalities()
            .flatMap(eq => equalityChildren(eq).map(child => String(child.data.label)))
            .sort();
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
        ui.autoApplyEqualityRules = false;
        ui.filterNoProgressMatches = true;
        ui.filterSolvesGoalMatches = false;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.selectedStructure = null;
    });

    afterEach(() => {
        ui.activeDrawingName = null;
        ui.toasts = [];
        ui.autoApplyEqualityRules = false;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.selectedStructure = null;
    });

    it('is off by default, so a rule application asserts no equality of its own', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);
        buildHostDrawing();

        applyRuleAt('Comp', 0);

        expect(ui.autoApplyEqualityRules).toBe(false);
        expect(getDrawing().getArtefacts().filter(a => a.sortName === 'Edge')).toHaveLength(3);
        expect(equalities()).toHaveLength(0);
    });

    it('applies every matching equality rule as soon as the box is checked', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();

        toggleAutoApplyEqualityRules();

        expect(ui.autoApplyEqualityRules).toBe(true);
        expect(equalities()).toHaveLength(1);
    });

    it('only auto-applies equality rules available in the selected structure', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();
        drawingStore.setStructure('NoEquality', []);

        setSelectedStructure('NoEquality');
        toggleAutoApplyEqualityRules();

        expect(ui.autoApplyEqualityRules).toBe(true);
        expect(equalities()).toHaveLength(0);
        expect(ui.toasts.filter(t => t.message.startsWith('Auto-applied'))).toHaveLength(0);

        // Back to an unrestricted workspace: the same pass now finds the rule.
        setSelectedStructure(null);
        toggleAutoApplyEqualityRules();
        toggleAutoApplyEqualityRules();

        expect(equalities()).toHaveLength(1);
        expect(ui.toasts.filter(t => t.message.startsWith('Auto-applied'))).toHaveLength(1);
    });

    it('ignores the artefact filter', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();
        const unrelated = makeVertex(getDrawing(), 'unrelated');
        toggleRuleFilterArtefact(unrelated);
        expect(computeRuleApplications().find(e => e.name === 'Eq')!.applications).toHaveLength(0);

        toggleAutoApplyEqualityRules();

        expect(equalities()).toHaveLength(1);
    });

    it('stops at a fixpoint and does not duplicate the asserted equality', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();

        toggleAutoApplyEqualityRules();
        toggleAutoApplyEqualityRules();
        toggleAutoApplyEqualityRules();

        expect(equalities()).toHaveLength(1);
    });

    it('keeps going until every matching equality rule is applied', () => {
        // 'EqEnds' asserts the two ends of every edge it matches: two
        // applications are available, and both have to run within the pass. The
        // two equalities overlap on v1, so the host ends up with a single
        // equality spanning the three vertices.
        drawingStore.addDrawing('EqEnds', buildEdgeEndpointEqualityRule());
        buildHostDrawing();

        expect(computeRuleApplications().map(e => [e.name, e.applications.length])).toEqual([['EqEnds', 2]]);

        toggleAutoApplyEqualityRules();

        const asserted = equalities();
        expect(asserted).toHaveLength(1);
        expect(equalityChildren(asserted[0]).map(a => String(a.data.label)).sort()).toEqual(['v0', 'v1', 'v2']);
    });

    it('applies equality rules after any application of any rule', () => {
        // The flag is set directly here: this test is about the trigger firing
        // on a rule application, not about checking the box.
        drawingStore.addDrawing('IsMono', buildIsMonoInChildLayerRule());
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();
        ui.autoApplyEqualityRules = true;

        expect(equalities()).toHaveLength(0);
        applyRuleAt('IsMono', 0);

        expect(getDrawing().getArtefacts().filter(a => a.sortName === 'isMono')).toHaveLength(1);
        expect(equalities()).toHaveLength(1);
    });

    it('leaves already asserted equalities alone when the box is unchecked again', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();

        toggleAutoApplyEqualityRules();
        toggleAutoApplyEqualityRules();
        toggleAutoApplyEqualityRules();

        expect(ui.autoApplyEqualityRules).toBe(true);
        expect(equalities()).toHaveLength(1);
    });

    it('reaches a fixpoint even with the no-progress filter disabled', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();
        ui.filterNoProgressMatches = false;

        toggleAutoApplyEqualityRules();

        expect(equalities()).toHaveLength(1);
    });

    it('reports what it applied in a single toast, counting repeated rules', () => {
        // 'EqEnds' matches both edges of the host, so the pass applies it twice.
        // The second application merges into the equality the first one created,
        // adding no artefact, so the count also guards the pass against treating
        // a merge as a failed application.
        drawingStore.addDrawing('EqEnds', buildEdgeEndpointEqualityRule());
        buildHostDrawing();

        toggleAutoApplyEqualityRules();

        expect(ui.toasts).toHaveLength(1);
        expect(ui.toasts[0].kind).toBe('info');
        expect(ui.toasts[0].message).toBe('Auto-applied 2 equality rule applications:\n- EqEnds (×2)');
    });

    it('uses the singular wording for a single application', () => {
        drawingStore.addDrawing('Eq', buildNonInjectiveEqualityRule());
        buildShortHostDrawing();

        toggleAutoApplyEqualityRules();

        expect(ui.toasts.map(t => t.message)).toEqual(['Auto-applied 1 equality rule application:\n- Eq']);
    });

    it('reports the pass once when a manual application triggers it', () => {
        drawingStore.addDrawing('IsMono', buildIsMonoInChildLayerRule());
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();
        ui.autoApplyEqualityRules = true;

        applyRuleAt('IsMono', 0);

        // The pass runs again on every application it makes; the re-entrancy
        // guard makes all but the outermost one silent.
        expect(ui.toasts.filter(t => t.message.startsWith('Auto-applied'))).toHaveLength(1);
    });

    it('says nothing when the pass has nothing to apply', () => {
        drawingStore.addDrawing('Eq', buildEqualityOnlyRule());
        buildHostDrawing();
        toggleAutoApplyEqualityRules();
        ui.toasts = [];

        // Nothing is left to apply, whether the box is re-checked...
        toggleAutoApplyEqualityRules();
        toggleAutoApplyEqualityRules();

        expect(ui.toasts.filter(t => t.message.startsWith('Auto-applied'))).toHaveLength(0);
    });

    it('applies a rule that has no injective match, with injective matching on', () => {
        drawingStore.addDrawing('Eq', buildNonInjectiveEqualityRule());
        buildShortHostDrawing();

        // The panel list follows the checkboxes, so the rule is not shown here.
        expect(computeRuleApplications().map(e => [e.name, e.applications.length])).toEqual([['Eq', 0]]);

        toggleAutoApplyEqualityRules();

        expect(equalityLabels()).toEqual(['v0', 'v1']);
    });

    it('applies a rule that only matches up to provable equality, with flexible matching off', () => {
        drawingStore.addDrawing('Eq', buildFlexibleEqualityRule());
        buildDetourHostDrawing();

        expect(computeRuleApplications().map(e => [e.name, e.applications.length])).toEqual([['Eq', 0]]);

        toggleAutoApplyEqualityRules();

        // The host already equates v1 with v3, so the asserted equality merges
        // with it into a single artefact.
        expect(equalities()).toHaveLength(1);
        expect(equalityLabels()).toEqual(['v0', 'v1', 'v2', 'v3']);
    });

    it('ignores the solves-the-goal filter', () => {
        drawingStore.addDrawing('Eq', buildNonInjectiveEqualityRule());
        buildShortHostDrawing();
        // A goal no application can prove, so the panel hides every match.
        getDrawing().addLayer('goal', 'Goal', 'root');
        getDrawing().newArtefact('Vertex', {}, { position: [0, 0], label: 'g' }, 'goal');
        ui.filterSolvesGoalMatches = true;

        expect(computeRuleApplications().map(e => [e.name, e.applications.length])).toEqual([['Eq', 0]]);

        toggleAutoApplyEqualityRules();

        expect(equalityLabels()).toEqual(['v0', 'v1']);
    });

    it('does not read the injective and flexible checkboxes', () => {
        drawingStore.addDrawing('Eq', buildNonInjectiveEqualityRule());
        buildShortHostDrawing();
        ui.filterInjectiveMatches = false;
        ui.filterFlexibleMatches = true;

        // The panel list now shows the match the pass would have used anyway.
        expect(computeRuleApplications().map(e => [e.name, e.applications.length])).toEqual([['Eq', 1]]);

        toggleAutoApplyEqualityRules();

        expect(equalityLabels()).toEqual(['v0', 'v1']);
    });

    it('never auto-applies a rule whose child layer holds more than equalities', () => {
        drawingStore.addDrawing('ChildEq', buildChildEqRule());
        buildHostDrawing();
        const before = getDrawing().getArtefacts().length;

        toggleAutoApplyEqualityRules();

        expect(getDrawing().getArtefacts().length).toBe(before);
    });
});

describe('applicable rule grouping', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.expandedRuleGroups.clear();
        ui.filterRedundantMatches = false;
        ui.filterNoProgressMatches = false;
        ui.filterSolvesGoalMatches = false;
    });

    afterEach(() => {
        ui.expandedRuleGroups.clear();
        ui.activeDrawingName = null;
        ui.filterRedundantMatches = true;
        ui.filterNoProgressMatches = true;
        ui.filterSolvesGoalMatches = false;
    });

    function buildManyVerticesHost(count: number): void {
        for (let i = 0; i < count; i++) {
            makeVertex(getDrawing(), `v${i}`);
        }
        drawingStore.addDrawing('Host', getDrawing());
        setActiveDrawing('Host');
    }

    it('only previews collapsed groups and computes the full list when expanded', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('Comp', rule);
        buildManyVerticesHost(RULE_APPLICATION_GROUP_THRESHOLD + 2);

        const collapsed = computeRuleApplications().find(e => e.name === 'Comp');
        expect(collapsed).toBeDefined();
        expect(collapsed!.truncated).toBe(true);
        expect(collapsed!.applicationCount).toBe(RULE_APPLICATION_PREVIEW_LIMIT);
        expect(collapsed!.applicationCount).toBeGreaterThan(RULE_APPLICATION_GROUP_THRESHOLD);
        expect(collapsed!.applications).toHaveLength(RULE_APPLICATION_PREVIEW_LIMIT);

        setRuleGroupExpanded('Comp', true);

        const expanded = computeRuleApplications().find(e => e.name === 'Comp');
        expect(expanded).toBeDefined();
        expect(expanded!.truncated).toBe(false);
        expect(expanded!.applicationCount).toBe(RULE_APPLICATION_GROUP_THRESHOLD + 2);
        expect(expanded!.applications).toHaveLength(RULE_APPLICATION_GROUP_THRESHOLD + 2);

        setRuleGroupExpanded('Comp', false);

        const recollapsed = computeRuleApplications().find(e => e.name === 'Comp');
        expect(recollapsed).toBeDefined();
        expect(recollapsed!.truncated).toBe(true);
        expect(recollapsed!.applicationCount).toBe(RULE_APPLICATION_PREVIEW_LIMIT);
    });

    it('computes every application of a collapsed rule below the preview limit', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('Comp', rule);
        buildManyVerticesHost(RULE_APPLICATION_GROUP_THRESHOLD - 2);

        const entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry).toBeDefined();
        expect(entry!.truncated).toBe(false);
        expect(entry!.applicationCount).toBe(RULE_APPLICATION_GROUP_THRESHOLD - 2);
        expect(entry!.applications).toHaveLength(RULE_APPLICATION_GROUP_THRESHOLD - 2);
    });

    it('reports no applications for a rule that does not match the host', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('Comp', rule);
        buildManyVerticesHost(0);

        const entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry).toBeDefined();
        expect(entry!.truncated).toBe(false);
        expect(entry!.applicationCount).toBe(0);
        expect(entry!.applications).toHaveLength(0);
    });

    it('keeps a single application complete and untruncated', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('Comp', rule);
        buildManyVerticesHost(1);

        const entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry).toBeDefined();
        expect(entry!.truncated).toBe(false);
        expect(entry!.applicationCount).toBe(1);
        expect(entry!.applications).toHaveLength(1);
    });
});

describe('applicable rule artefact filter', () => {
    function buildSingleVertexRule(): void {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        drawingStore.addDrawing('Comp', rule);
    }

    function buildHost(count: number): void {
        for (let i = 0; i < count; i++) {
            makeVertex(getDrawing(), `v${i}`);
        }
        drawingStore.addDrawing('Host', getDrawing());
        setActiveDrawing('Host');
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.expandedRuleGroups.clear();
        ui.filterRedundantMatches = false;
        ui.filterNoProgressMatches = false;
        ui.filterSolvesGoalMatches = false;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.toasts = [];
    });

    afterEach(() => {
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.expandedRuleGroups.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
        ui.filterRedundantMatches = true;
        ui.filterNoProgressMatches = true;
        ui.filterSolvesGoalMatches = false;
    });

    it('picks artefacts by clicking the tree, and toggling keeps the picker active', () => {
        buildSingleVertexRule();
        buildHost(2);
        const [v0, v1] = getDrawing().getArtefacts();

        toggleRuleFilterPicking();
        expect(ui.ruleFilterPicking).toBe(true);
        expect(ui.dependencyPickingFor).toBeNull();
        expect(ui.inspectedArtefact).toBeNull();

        onArtefactNodeClick(v0);
        expect(selectedRuleFilterArtefacts()).toEqual([v0]);
        expect(ui.ruleFilterPicking).toBe(true);

        onArtefactNodeClick(v0);
        expect(selectedRuleFilterArtefacts()).toEqual([]);

        onArtefactNodeClick(v0);
        onArtefactNodeClick(v1);
        expect(selectedRuleFilterArtefacts()).toEqual([v0, v1]);
    });

    it('ignores artefacts that cannot occur in a match', () => {
        buildSingleVertexRule();
        buildHost(2);
        const [v0, v1] = getDrawing().getArtefacts();
        const equality = getDrawing().newEqualityArtefact([v0, v1], 'root');
        getDrawing().addLayer('child', 'Child', 'root');
        const childVertex = makeVertex(getDrawing(), 'child');
        getDrawing().setArtefactLayer(childVertex, 'child');

        toggleRuleFilterArtefact(equality);
        toggleRuleFilterArtefact(childVertex);

        expect(selectedRuleFilterArtefacts()).toEqual([]);
        expect(ui.toasts).toHaveLength(2);
    });

    it('restricts collapsed previews and counts with AND semantics', () => {
        buildSingleVertexRule();
        buildHost(RULE_APPLICATION_GROUP_THRESHOLD + 2);
        const [v0, v1] = getDrawing().getArtefacts();

        let entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry!.truncated).toBe(true);
        expect(entry!.applicationCount).toBe(RULE_APPLICATION_PREVIEW_LIMIT);

        toggleRuleFilterArtefact(v0);
        entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry!.truncated).toBe(false);
        expect(entry!.applicationCount).toBe(1);
        expect(entry!.applications[0].matchedArtefacts.values().next().value).toBe(v0);

        toggleRuleFilterArtefact(v1);
        entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry!.applicationCount).toBe(0);
        expect(entry!.applications).toHaveLength(0);

        clearRuleFilterArtefacts();
        entry = computeRuleApplications().find(e => e.name === 'Comp');
        expect(entry!.truncated).toBe(true);
        expect(entry!.applicationCount).toBe(RULE_APPLICATION_PREVIEW_LIMIT);
    });

    it('clears the selection on a drawing switch and prunes removed artefacts', () => {
        buildSingleVertexRule();
        buildHost(1);
        const v0 = getDrawing().getArtefacts()[0];
        toggleRuleFilterArtefact(v0);
        expect(selectedRuleFilterArtefacts()).toEqual([v0]);

        removeArtefactNode(v0);
        expect(selectedRuleFilterArtefacts()).toEqual([]);

        const v1 = makeVertex(getDrawing(), 'v1');
        toggleRuleFilterArtefact(v1);
        drawingStore.addDrawing('Other', new Drawing(sortStore));
        setActiveDrawing('Other');
        expect(ui.ruleFilterArtefacts.size).toBe(0);
        expect(ui.ruleFilterPicking).toBe(false);
    });
});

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

function addSortArtefacts(rule: Drawing, sortName: string): void {
    if (sortName === 'Vertex') {
        makeVertex(rule, 'v');
        return;
    }
    const v0 = makeVertex(rule, 'v0');
    const v1 = makeVertex(rule, 'v1');
    const edge = makeEdge(rule, 'e', v0, v1);
    if (sortName === 'Edge') return;
    if (sortName === 'isMono') {
        rule.newArtefact('isMono', { arrow: edge }, {}, 'root');
        return;
    }
    if (sortName === 'isId') {
        rule.newArtefact('isId', { arrow: edge }, {}, 'root');
        return;
    }
    throw new Error(`Unsupported test sort '${sortName}'.`);
}

function addRule(name: string, ruleSorts: string[], usedRuleNames?: string[]): void {
    const rule = makeDrawing();
    for (const sortName of ruleSorts) {
        addSortArtefacts(rule, sortName);
    }
    rule.addLayer('conclusion', 'Conclusion', 'root');
    rule.setIsRule(true);
    if (usedRuleNames) {
        rule.setProofTrace({
            version: PROOF_TRACE_VERSION,
            drawingName: 'Host',
            usedRuleNames,
            steps: []
        });
    }
    drawingStore.addDrawing(name, rule);
}

describe('algebraic structures', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        drawingStore.clear();
        getDrawing().clear(true);
        ui.selectedStructure = null;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.ruleFilterArtefacts.clear();
    });

    afterEach(() => {
        drawingStore.clear();
        getDrawing().clear(true);
        ui.selectedStructure = null;
        ui.ruleFilterArtefacts.clear();
    });

    it('keeps every rule available when no structure is selected', () => {
        addRule('Axiom', ['Edge']);
        addRule('Derived', ['isMono'], ['Axiom']);
        addRule('Unrelated', ['isId']);
        drawingStore.setStructure('Mono', ['Axiom']);

        expect(selectedStructureRuleNames()).toBeNull();
        expect(computeRuleMatches().map(entry => entry.name)).toEqual(['Axiom', 'Derived', 'Unrelated']);
        expect(matchingRuleNames('*')).toEqual(['Axiom', 'Derived', 'Unrelated']);
    });

    it('restricts rule matches and the rule-name preview to the selected structure', () => {
        addRule('Axiom', ['Edge']);
        addRule('Derived', ['isMono'], ['Axiom']);
        addRule('Unrelated', ['isId']);
        drawingStore.setStructure('Mono', ['Axiom']);

        setSelectedStructure('Mono');

        expect([...selectedStructureRuleNames()!]).toEqual(['Axiom', 'Derived']);
        expect(computeRuleMatches().map(entry => entry.name)).toEqual(['Axiom', 'Derived']);
        expect(matchingRuleNames('*')).toEqual(['Axiom', 'Derived']);
    });

    it('closes the available rules over proof-trace dependencies', () => {
        addRule('Base', ['Vertex']);
        addRule('Mid', ['Vertex'], ['Base']);
        addRule('Top', ['Vertex'], ['Mid']);
        addRule('NoTrace', ['Vertex']);
        addRule('DependsOnUnavailable', ['Vertex'], ['NoTrace']);
        drawingStore.setStructure('Nested', ['Base']);

        setSelectedStructure('Nested');

        expect([...selectedStructureRuleNames()!]).toEqual(['Base', 'Mid', 'Top']);
        expect(matchingRuleNames('*')).toEqual(['Base', 'Mid', 'Top']);
    });

    it('makes a reversible rule available when its non-conclusion sorts are available', () => {
        addRule('EdgesAxiom', ['Edge']);
        const reversible = buildSecondOrderRule();
        reversible.setIsReversible(true);
        drawingStore.addDrawing('Reversible', reversible);
        drawingStore.setStructure('Mono', ['EdgesAxiom']);

        setSelectedStructure('Mono');

        expect([...selectedStructureRuleNames()!].sort()).toEqual(['EdgesAxiom', 'Reversible']);
        expect(matchingRuleNames('*')).toContain('Reversible > Premise A (reverse)');
        expect([...selectedStructureSortNames()!].sort()).toEqual([
            'Edge',
            'Equality',
            'Vertex',
            'isMono'
        ]);
    });

    it('adds conclusion sorts for a reversible rule whose proof trace is already satisfied', () => {
        addRule('EdgesAxiom', ['Edge']);
        const reversible = buildSecondOrderRule();
        reversible.setIsReversible(true);
        reversible.setProofTrace({
            version: PROOF_TRACE_VERSION,
            drawingName: 'Host',
            usedRuleNames: ['EdgesAxiom'],
            steps: []
        });
        drawingStore.addDrawing('Reversible', reversible);
        drawingStore.setStructure('Mono', ['EdgesAxiom']);

        setSelectedStructure('Mono');

        expect([...selectedStructureRuleNames()!].sort()).toEqual(['EdgesAxiom', 'Reversible']);
        expect([...selectedStructureSortNames()!].sort()).toEqual([
            'Edge',
            'Equality',
            'Vertex',
            'isMono'
        ]);
    });

    it('does not make a reversible rule available when a non-conclusion sort is missing', () => {
        addRule('VertexAxiom', ['Vertex']);
        const reversible = buildSecondOrderRule();
        reversible.setIsReversible(true);
        drawingStore.addDrawing('Reversible', reversible);
        drawingStore.setStructure('Mono', ['VertexAxiom']);

        setSelectedStructure('Mono');

        expect([...selectedStructureRuleNames()!]).toEqual(['VertexAxiom']);
        expect([...selectedStructureSortNames()!].sort()).toEqual(['Equality', 'Vertex']);
    });

    it('closes proof traces over automatically available reversible rules', () => {
        addRule('EdgesAxiom', ['Edge']);
        const reversible = buildSecondOrderRule();
        reversible.setIsReversible(true);
        drawingStore.addDrawing('Reversible', reversible);
        addRule('Derived', ['isMono'], ['Reversible']);
        drawingStore.setStructure('Mono', ['EdgesAxiom']);

        setSelectedStructure('Mono');

        expect([...selectedStructureRuleNames()!].sort()).toEqual([
            'Derived',
            'EdgesAxiom',
            'Reversible'
        ]);
    });

    it('makes remapped copies available under the source name and applies them', () => {
        if (!sortStore.getSort('Vertex2')) sortStore.newSortCopy('Vertex2', 'Vertex');
        if (!sortStore.getSort('Edge2')) sortStore.newSortCopy('Edge2', 'Edge', { Vertex: 'Vertex2' });

        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule);
        const remap = { Vertex: 'Vertex2', Edge: 'Edge2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Comp', remap }]);

        setSelectedStructure('Mono');
        const name = ruleCopyName('Comp', remap);

        const host = getDrawing();
        const v0 = host.newArtefact('Vertex2', {}, { position: [0, 0], label: 'h0' }, 'root');
        const v1 = host.newArtefact('Vertex2', {}, { position: [1, 0], label: 'h1' }, 'root');
        const v2 = host.newArtefact('Vertex2', {}, { position: [2, 0], label: 'h2' }, 'root');
        host.newArtefact('Edge2', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e1' }, 'root');
        host.newArtefact('Edge2', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root');
        drawingStore.addDrawing('Host', host);
        ui.activeDrawingName = 'Host';

        expect([...selectedStructureRuleNames()!]).toEqual([name]);
        expect(matchingRuleNames('*')).toEqual(['Comp']);

        const entry = computeRuleMatches().find(match => match.name === name)!;
        expect(entry.displayName).toBe('Comp');
        expect(entry.copyOf).toEqual({ source: 'Comp', remap: { Edge: 'Edge2', Vertex: 'Vertex2' } });
        expect(entry.applications.length).toBeGreaterThan(0);

        applyRuleAt(name, 0);

        expect(getDrawing().getArtefacts().length).toBe(6);
    });

    it('exposes reverse rules of remapped reversible copies', () => {
        if (!sortStore.getSort('Vertex2')) sortStore.newSortCopy('Vertex2', 'Vertex');
        if (!sortStore.getSort('Edge2')) sortStore.newSortCopy('Edge2', 'Edge', { Vertex: 'Vertex2' });
        if (!sortStore.getSort('isMono2')) sortStore.newSortCopy('isMono2', 'isMono', { Edge: 'Edge2' });

        const reversible = buildSecondOrderRule();
        reversible.setIsReversible(true);
        drawingStore.addDrawing('Reversible', reversible);
        const remap = { Vertex: 'Vertex2', Edge: 'Edge2', isMono: 'isMono2' };
        drawingStore.setStructure('Mono', [{ copyOf: 'Reversible', remap }]);
        setSelectedStructure('Mono');

        const name = ruleCopyName('Reversible', remap);
        const reverseName = reverseRuleEntryName(name, 'Premise A');
        const reverse = computeRuleMatches().find(entry => entry.name === reverseName);

        expect(reverse?.displayName).toBe(reverseRuleEntryName('Reversible', 'Premise A'));
        expect(reverse?.reverseOf).toEqual({ ruleName: name, premiseName: 'Premise A' });
        expect(reverse?.copyOf).toEqual({
            source: 'Reversible',
            remap: { Edge: 'Edge2', Vertex: 'Vertex2', isMono: 'isMono2' }
        });
    });

    it('shows sorts from the listed axioms only, plus their dependencies', () => {
        addRule('EdgesAxiom', ['Edge']);
        addRule('MonoDerived', ['isMono'], ['EdgesAxiom']);
        addRule('Unrelated', ['isId']);
        drawingStore.setStructure('Edges', ['EdgesAxiom']);

        setSelectedStructure('Edges');

        expect([...selectedStructureSortNames()!].sort()).toEqual(['Edge', 'Equality', 'Vertex']);
    });

    it('ignores a structure name that does not exist', () => {
        addRule('Axiom', ['Vertex']);
        drawingStore.setStructure('Mono', ['Axiom']);

        setSelectedStructure('Missing');

        expect(ui.selectedStructure).toBeNull();
        expect(selectedStructureRuleNames()).toBeNull();
        expect(selectedStructureSortNames()).toBeNull();
    });

    it('falls back to unrestricted use when the selected structure disappears', () => {
        addRule('Axiom', ['Vertex']);
        drawingStore.setStructure('Mono', ['Axiom']);
        setSelectedStructure('Mono');
        expect(selectedStructureRuleNames()).not.toBeNull();

        drawingStore.clear();

        // The helpers cope with a stale selection; the UI effect clears it.
        expect(selectedStructureRuleNames()).toBeNull();
        expect(selectedStructureSortNames()).toBeNull();
    });
});

// Compact version of the slow rule repro: only sorts.json and drawings.json are
// needed because the test computes matches rather than drawing the artefacts.
const SLOW_ARCHIVE = "<===> sorts.json\n[{\"name\":\"Vertex\",\"data\":{\"position\":\"position\"},\"deps\":{},\"equations\":[]},{\"name\":\"Edge\",\"data\":{\"width\":\"number\",\"bend\":{\"type\":\"slider\",\"min\":-500,\"max\":500,\"default\":0}},\"deps\":{\"source\":\"Vertex\",\"target\":\"Vertex\"},\"equations\":[]},{\"name\":\"Triangle\",\"data\":{\"bend\":{\"type\":\"slider\",\"min\":-500,\"max\":500,\"default\":0}},\"deps\":{\"1\":\"Edge\",\"2\":\"Edge\",\"o\":\"Edge\"},\"equations\":[\"1.source = o.source\",\"1.target = 2.source\",\"2.target = o.target\"]},{\"name\":\"isId\",\"data\":{},\"deps\":{\"arrow\":\"Edge\"},\"equations\":[]}]\n<===> drawings.json\n{\"drawings\":[{\"name\":\"aux\",\"layers\":[{\"id\":\"root\",\"name\":\"Root Layer\",\"parentId\":null,\"color\":\"#3498db\",\"colorEnabled\":false,\"visible\":true},{\"id\":\"layer-mwdoic24\",\"name\":\"Goal\",\"parentId\":\"root\",\"color\":\"#319e0c\",\"colorEnabled\":true,\"visible\":true}],\"artefacts\":[{\"id\":\"a1\",\"sortName\":\"Vertex\",\"layerId\":\"root\",\"dependencies\":{},\"data\":{\"position\":[300,300],\"label\":\"a\"}},{\"id\":\"a2\",\"sortName\":\"Vertex\",\"layerId\":\"root\",\"dependencies\":{},\"data\":{\"position\":[400,300],\"label\":\"a\"}},{\"id\":\"a3\",\"sortName\":\"Edge\",\"layerId\":\"root\",\"dependencies\":{\"source\":\"a1\",\"target\":\"a2\"},\"data\":{\"width\":2,\"bend\":-16,\"label\":\"ida\"}},{\"id\":\"a4\",\"sortName\":\"isId\",\"layerId\":\"root\",\"dependencies\":{\"arrow\":\"a3\"},\"data\":{}},{\"id\":\"a5\",\"sortName\":\"Edge\",\"layerId\":\"root\",\"dependencies\":{\"source\":\"a2\",\"target\":\"a1\"},\"data\":{\"width\":2,\"bend\":-27,\"label\":\"ida\"}},{\"id\":\"a6\",\"sortName\":\"isId\",\"layerId\":\"root\",\"dependencies\":{\"arrow\":\"a5\"},\"data\":{}},{\"id\":\"a7\",\"sortName\":\"Equality\",\"layerId\":\"root\",\"dependencies\":{\"0\":\"a1\",\"1\":\"a2\"},\"data\":{}},{\"id\":\"a8\",\"sortName\":\"Equality\",\"layerId\":\"root\",\"dependencies\":{\"0\":\"a3\",\"1\":\"a5\"},\"data\":{}},{\"id\":\"a9\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a2\",\"target\":\"a1\"},\"data\":{\"width\":2,\"bend\":-67,\"label\":\"$f*\"}},{\"id\":\"a10\",\"sortName\":\"Vertex\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{},\"data\":{\"position\":[200,300],\"label\":\"a\"}},{\"id\":\"a11\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a1\",\"target\":\"a10\"},\"data\":{\"width\":2,\"bend\":-16,\"label\":\"ida\"}},{\"id\":\"a12\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a11\"},\"data\":{}},{\"id\":\"a13\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a10\",\"target\":\"a1\"},\"data\":{\"width\":2,\"bend\":-27,\"label\":\"ida\"}},{\"id\":\"a14\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a13\"},\"data\":{}},{\"id\":\"a15\",\"sortName\":\"Vertex\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{},\"data\":{\"position\":[600,300],\"label\":\"b\"}},{\"id\":\"a16\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a2\",\"target\":\"a15\"},\"data\":{\"width\":2,\"bend\":-16,\"label\":\"idb\"}},{\"id\":\"a17\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a16\"},\"data\":{}},{\"id\":\"a18\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a15\",\"target\":\"a2\"},\"data\":{\"width\":2,\"bend\":-27,\"label\":\"idb\"}},{\"id\":\"a19\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a18\"},\"data\":{}},{\"id\":\"a20\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a3\",\"2\":\"a9\",\"o\":\"a11\"},\"data\":{\"bend\":0}},{\"id\":\"a21\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a3\",\"2\":\"a9\",\"o\":\"a13\"},\"data\":{\"bend\":0}},{\"id\":\"a22\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a9\",\"2\":\"a3\",\"o\":\"a16\"},\"data\":{\"bend\":0}},{\"id\":\"a23\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a9\",\"2\":\"a3\",\"o\":\"a18\"},\"data\":{\"bend\":0}},{\"id\":\"a24\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a1\",\"1\":\"a10\"},\"data\":{}},{\"id\":\"a25\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a11\",\"1\":\"a13\"},\"data\":{}},{\"id\":\"a26\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a2\",\"1\":\"a15\"},\"data\":{}},{\"id\":\"a27\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a16\",\"1\":\"a18\"},\"data\":{}}],\"isRule\":true,\"isFirstOrder\":true},{\"name\":\"slow\",\"layers\":[{\"id\":\"root\",\"name\":\"Root Layer\",\"parentId\":null,\"color\":\"#3498db\",\"colorEnabled\":false,\"visible\":true},{\"id\":\"layer-mwdoic24\",\"name\":\"Goal\",\"parentId\":\"root\",\"color\":\"#319e0c\",\"colorEnabled\":true,\"visible\":true}],\"artefacts\":[{\"id\":\"a1\",\"sortName\":\"Vertex\",\"layerId\":\"root\",\"dependencies\":{},\"data\":{\"position\":[300,300],\"label\":\"a\"}},{\"id\":\"a2\",\"sortName\":\"Vertex\",\"layerId\":\"root\",\"dependencies\":{},\"data\":{\"position\":[400,300],\"label\":\"a\"}},{\"id\":\"a3\",\"sortName\":\"Edge\",\"layerId\":\"root\",\"dependencies\":{\"source\":\"a1\",\"target\":\"a2\"},\"data\":{\"width\":2,\"bend\":-16,\"label\":\"ida\"}},{\"id\":\"a4\",\"sortName\":\"isId\",\"layerId\":\"root\",\"dependencies\":{\"arrow\":\"a3\"},\"data\":{}},{\"id\":\"a5\",\"sortName\":\"Edge\",\"layerId\":\"root\",\"dependencies\":{\"source\":\"a2\",\"target\":\"a1\"},\"data\":{\"width\":2,\"bend\":-27,\"label\":\"ida\"}},{\"id\":\"a6\",\"sortName\":\"isId\",\"layerId\":\"root\",\"dependencies\":{\"arrow\":\"a5\"},\"data\":{}},{\"id\":\"a7\",\"sortName\":\"Equality\",\"layerId\":\"root\",\"dependencies\":{\"0\":\"a1\",\"1\":\"a2\"},\"data\":{}},{\"id\":\"a8\",\"sortName\":\"Equality\",\"layerId\":\"root\",\"dependencies\":{\"0\":\"a3\",\"1\":\"a5\"},\"data\":{}},{\"id\":\"a9\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a2\",\"target\":\"a1\"},\"data\":{\"width\":2,\"bend\":-67,\"label\":\"$f*\"}},{\"id\":\"a10\",\"sortName\":\"Vertex\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{},\"data\":{\"position\":[200,300],\"label\":\"a\"}},{\"id\":\"a11\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a1\",\"target\":\"a10\"},\"data\":{\"width\":2,\"bend\":-16,\"label\":\"ida\"}},{\"id\":\"a12\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a11\"},\"data\":{}},{\"id\":\"a13\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a10\",\"target\":\"a1\"},\"data\":{\"width\":2,\"bend\":-27,\"label\":\"ida\"}},{\"id\":\"a14\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a13\"},\"data\":{}},{\"id\":\"a15\",\"sortName\":\"Vertex\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{},\"data\":{\"position\":[600,300],\"label\":\"b\"}},{\"id\":\"a16\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a2\",\"target\":\"a15\"},\"data\":{\"width\":2,\"bend\":-16,\"label\":\"idb\"}},{\"id\":\"a17\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a16\"},\"data\":{}},{\"id\":\"a18\",\"sortName\":\"Edge\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"source\":\"a15\",\"target\":\"a2\"},\"data\":{\"width\":2,\"bend\":-27,\"label\":\"idb\"}},{\"id\":\"a19\",\"sortName\":\"isId\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"arrow\":\"a18\"},\"data\":{}},{\"id\":\"a20\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a3\",\"2\":\"a9\",\"o\":\"a11\"},\"data\":{\"bend\":0}},{\"id\":\"a21\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a3\",\"2\":\"a9\",\"o\":\"a13\"},\"data\":{\"bend\":0}},{\"id\":\"a22\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a9\",\"2\":\"a3\",\"o\":\"a16\"},\"data\":{\"bend\":0}},{\"id\":\"a23\",\"sortName\":\"Triangle\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"1\":\"a9\",\"2\":\"a3\",\"o\":\"a18\"},\"data\":{\"bend\":0}},{\"id\":\"a24\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a1\",\"1\":\"a10\"},\"data\":{}},{\"id\":\"a25\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a11\",\"1\":\"a13\"},\"data\":{}},{\"id\":\"a26\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a2\",\"1\":\"a15\"},\"data\":{}},{\"id\":\"a27\",\"sortName\":\"Equality\",\"layerId\":\"layer-mwdoic24\",\"dependencies\":{\"0\":\"a16\",\"1\":\"a18\"},\"data\":{}}],\"isRule\":false,\"isFirstOrder\":false}]}";

describe('solves-the-goal filter on the slow repro', () => {
    afterEach(() => {
        sortStore.clear();
        registerDefaultSorts(sortStore);
        ui.activeDrawingName = null;
        ui.filterSolvesGoalMatches = false;
        ui.ruleNameFilter = '';
        ui.computedRuleNameFilter = '';
    });

    it('keeps both proving matches without rebuilding equality graphs per candidate', () => {
        sortStore.clear();
        drawingStore.clear();
        getDrawing().clear(true);
        ui.activeDrawingName = null;
        ui.expandedRuleGroups.clear();
        ui.ruleFilterArtefacts.clear();
        ui.ruleNameFilter = '';
        ui.computedRuleNameFilter = '';
        ui.filterRedundantMatches = true;
        ui.filterNoProgressMatches = true;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.filterSolvesGoalMatches = false;

        loadHrxArchive(SLOW_ARCHIVE, sortStore, drawingStore);
        expect(setActiveDrawing('slow')).toBe(true);

        ui.ruleNameFilter = '*';
        ui.computedRuleNameFilter = '*';
        ui.filterSolvesGoalMatches = true;

        const areEqualSpy = vi.spyOn(Drawing.prototype, 'areEqual');
        try {
            const entries = computeRuleApplications();
            expect(entries.map(entry => [entry.name, entry.applications.length])).toEqual([['aux', 2]]);
            expect(entries[0].hiddenSolvesGoal).toBe(0);
            expect(areEqualSpy).not.toHaveBeenCalled();
        } finally {
            areEqualSpy.mockRestore();
        }
    });
});

describe('rule name filter matching', () => {
    it('treats empty as none, "*" as all, and otherwise matches case-insensitively', () => {
        expect(ruleNameMatches('Comp', '')).toBe(false);
        expect(ruleNameMatches('Comp', '   ')).toBe(false);
        expect(ruleNameMatches('Comp', 'nomatch')).toBe(false);
        expect(ruleNameMatches('Comp', '*')).toBe(true);
        expect(ruleNameMatches('Comp', '  *  ')).toBe(true);
        expect(ruleNameMatches('Composable Edges', 'posable')).toBe(true);
        expect(ruleNameMatches('Composable Edges', 'POSABLE')).toBe(true);
    });
});
