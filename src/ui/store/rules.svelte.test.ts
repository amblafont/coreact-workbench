import { describe, it, expect, afterEach } from 'vitest';
import {
    ui,
    getDrawing,
    drawingStore,
    sortStore
} from './state.svelte.ts';
import {
    computeRuleApplications,
    toggleFilterInjectiveMatches,
    toggleFilterFlexibleMatches,
    toggleFilterRedundantMatches,
    toggleFilterNoProgressMatches,
    toggleFilterSolvesGoalMatches
} from './rules';
import {
    toggleRuleFilterArtefact,
    clearRuleFilterArtefacts
} from './editing';
import { setActiveDrawing } from './drawings';
import { registerDefaultSorts } from '../../test-support/buildDemo';
import { buildComposableEdgesRule, buildComposableHost, makeVertex } from '../../test-support/helpers';

describe('rule filter reactivity (ui.* state)', () => {
    afterEach(() => {
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.filterRedundantMatches = true;
        ui.filterNoProgressMatches = true;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.filterSolvesGoalMatches = false;
    });

    it('recompute the entries $derived when a filter toggles', () => {
        registerDefaultSorts(sortStore);
        drawingStore.clear();
        getDrawing().clear(true);
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Rule', rule, 'category');
        const { host } = buildComposableHost();
        drawingStore.addDrawing('Host', host, 'category');
        setActiveDrawing('Host');

        let entries = $derived(computeRuleApplications());
        const read = () => entries;

        const baseline = read();
        expect(baseline.length).toBeGreaterThan(0);

        toggleFilterInjectiveMatches();
        expect(read()).not.toBe(baseline);

        const afterInjective = read();
        toggleFilterFlexibleMatches();
        expect(read()).not.toBe(afterInjective);

        const afterFlexible = read();
        toggleFilterRedundantMatches();
        expect(read()).not.toBe(afterFlexible);

        const afterRedundant = read();
        toggleFilterNoProgressMatches();
        expect(read()).not.toBe(afterRedundant);

        const afterNoProgress = read();
        toggleFilterSolvesGoalMatches();
        expect(read()).not.toBe(afterNoProgress);
    });

    it('recompute the entries when a required artefact is picked', () => {
        registerDefaultSorts(sortStore);
        drawingStore.clear();
        getDrawing().clear(true);
        ui.filterRedundantMatches = false;
        ui.filterNoProgressMatches = false;
        ui.filterSolvesGoalMatches = false;
        ui.filterInjectiveMatches = true;
        ui.filterFlexibleMatches = false;
        ui.ruleFilterArtefacts.clear();
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Rule', rule, 'category');
        const { host } = buildComposableHost();
        const unrelated = makeVertex(host, 'unrelated');
        drawingStore.addDrawing('Host', host, 'category');
        setActiveDrawing('Host');

        let entries = $derived(computeRuleApplications());
        const read = () => entries;
        expect(read()[0].applications).toHaveLength(1);

        const baseline = read();
        toggleRuleFilterArtefact(unrelated);
        const restricted = read();
        expect(restricted).not.toBe(baseline);
        expect(restricted[0].applications).toHaveLength(0);

        clearRuleFilterArtefacts();
        expect(read()[0].applications).toHaveLength(1);
    });
});
