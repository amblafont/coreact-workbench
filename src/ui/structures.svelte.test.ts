import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Drawing } from '../index.svelte.ts';
import { PROOF_TRACE_VERSION } from '../proof_trace';
import { registerDefaultSorts } from '../demo/buildDemo';
import { buildSecondOrderRule, makeDrawing, makeEdge, makeVertex } from '../demo/helpers';
import {
    computeRuleMatches,
    drawingStore,
    getDrawing,
    matchingRuleNames,
    selectedStructureRuleNames,
    selectedStructureSortNames,
    setSelectedStructure,
    sortStore,
    ui
} from './store.svelte.ts';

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
