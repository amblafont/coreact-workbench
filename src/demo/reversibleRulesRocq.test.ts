import { describe, it, expect } from 'vitest';
import { Drawing, DrawingStore, applyFirstOrderRule, findFirstOrderRuleApplications, generateFirstOrderReverseRules, reverseRuleEntryName } from '../index.svelte.ts';
import { RocqRecorder } from '../rocq_recording.svelte.ts';
import { exportDrawingsToRocq, ruleParamBaseName } from '../rocq_export';
import { replayRocqProofTrace } from '../proof_trace_replay';
import { buildSecondOrderRule, makeVertex, makeEdge } from '../test-support/helpers';

// Mirrors demo/rules.test.ts's reverse-rule host, but on a drawing shaped like
// a first-order statement (root + 'Goal' child), so a RocqRecorder can be
// started on it directly.
function buildReverseHost(sortStore: Drawing['sortStore']): Drawing {
    const host = new Drawing(sortStore);
    host.addLayer('goal', 'Goal', 'root');
    const v0 = makeVertex(host, 'v0');
    const v1 = makeVertex(host, 'v1');
    const v2 = makeVertex(host, 'v2');
    makeEdge(host, 'f', v0, v1);
    makeEdge(host, 'g', v1, v2);
    makeEdge(host, 'h', v0, v2);
    const f = host.getArtefacts().find(a => a.data.label === 'f')!;
    host.newArtefact('category.isMono', { arrow: f }, {}, 'root');
    const dv = makeVertex(host, 'dv');
    // Never asserted equal to anything, so the 'Goal' layer stays unprovable.
    makeEdge(host, 'goal-edge', dv, v0, 'goal');
    return host;
}

describe('Rocq export of reversible rules', () => {
    it('emits an extra admitted Parameter per premise for a reversible rule', () => {
        const rule = buildSecondOrderRule();
        rule.setIsReversible(true);

        const code = exportDrawingsToRocq([{ name: 'SO', drawing: rule }], rule.sortStore);

        expect(code).toContain(`Parameter ${ruleParamBaseName('SO')} :`);
        expect(code).toContain(`Parameter ${ruleParamBaseName(reverseRuleEntryName('SO', 'Premise A'))} :`);
    });

    it('emits nothing extra for a non-reversible rule', () => {
        const rule = buildSecondOrderRule();

        const code = exportDrawingsToRocq([{ name: 'SO', drawing: rule }], rule.sortStore);

        expect(code).toContain(`Parameter ${ruleParamBaseName('SO')} :`);
        expect(code).not.toContain(ruleParamBaseName(reverseRuleEntryName('SO', 'Premise A')));
    });
});

describe('recording and replaying a reverse rule application', () => {
    it('records the real rule name plus the premise, and references the reverse parameter in the script', () => {
        const rule = buildSecondOrderRule();
        rule.setIsReversible(true);
        const store = new DrawingStore();
        store.addDrawing('SO', rule, 'category');

        const host = buildReverseHost(rule.sortStore);
        store.addDrawing('Main', host, 'category');

        const [reverseResult] = generateFirstOrderReverseRules(rule);
        const virtualName = reverseRuleEntryName('SO', reverseResult.premiseName);

        const recorder = new RocqRecorder();
        recorder.start(host, 'Main', rule.sortStore);
        const snapshot = recorder.takeSnapshot()!;

        const apps = findFirstOrderRuleApplications(reverseResult.drawing, host);
        expect(apps.length).toBeGreaterThan(0);
        const applied = applyFirstOrderRule(reverseResult.drawing, host, apps[0]);
        recorder.recordRuleApply(
            reverseResult.drawing,
            virtualName,
            apps[0],
            host,
            applied,
            'Main',
            rule.sortStore,
            { ruleName: 'SO', premiseName: reverseResult.premiseName }
        );

        // Credited to the real axiom, not the synthetic display name.
        expect(recorder.getUsedRuleNames()).toEqual(['SO']);

        const { script, trace } = recorder.stopWithProofTrace();
        expect(trace.usedRuleNames).toEqual(['SO']);
        expect(trace.steps).toHaveLength(1);
        const step = trace.steps[0];
        if (step.kind !== 'ruleApply') throw new Error('Expected a rule application step.');
        expect(step.ruleName).toBe('SO');
        expect(step.reversePremiseName).toBe('Premise A');
        expect(script).toContain(`@${ruleParamBaseName(virtualName)}`);

        snapshot.setRocqProof(script);
        snapshot.setProofTrace(trace);
        store.addDrawing('Main proof', snapshot, 'category');

        const replay = replayRocqProofTrace(trace, store, rule.sortStore);
        expect(replay.script).toBe(script);
        expect(replay.stepCount).toBe(1);
    });
});
