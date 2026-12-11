import { describe, expect, it } from 'vitest';
import { buildComposableEdgesRule, makeStore, newSortStore } from '../../test-support/helpers';
import { PROOF_TRACE_VERSION, type ProofTrace } from '../../proof_trace';

function trace(drawingName: string, usedRuleNames: string[]): ProofTrace {
    return {
        version: PROOF_TRACE_VERSION,
        drawingName,
        usedRuleNames,
        steps: []
    };
}

describe('structure catalog derived category', () => {
    it('moves rules justified by a base rule out of the other category', () => {
        const store = makeStore();

        const { rule: axiom } = buildComposableEdgesRule();
        axiom.setIsAxiom(true);
        store.addDrawing('Ax', axiom, 'category');

        const { rule: derived } = buildComposableEdgesRule();
        derived.setProofTrace(trace('DerivedRule', ['Ax']));
        store.addDrawing('DerivedRule', derived, 'category');

        const { rule: unproved } = buildComposableEdgesRule();
        unproved.setProofTrace(trace('Unproved', ['Missing']));
        store.addDrawing('Unproved', unproved, 'category');

        const catalog = store.getStructureCatalog('category')!;
        expect(catalog.axioms.map(item => item.name)).toEqual(['Ax']);
        expect(catalog.derived.map(item => item.name)).toEqual(['DerivedRule']);
        expect(catalog.other.map(item => item.name)).toEqual(['Unproved']);
    });

    it('finds rules derived from other derived rules', () => {
        const store = makeStore();

        const { rule: axiom } = buildComposableEdgesRule();
        axiom.setIsAxiom(true);
        store.addDrawing('Ax', axiom, 'category');

        const { rule: first } = buildComposableEdgesRule();
        first.setProofTrace(trace('First', ['Ax']));
        store.addDrawing('First', first, 'category');

        const { rule: second } = buildComposableEdgesRule();
        second.setProofTrace(trace('Second', ['First']));
        store.addDrawing('Second', second, 'category');

        const catalog = store.getStructureCatalog('category')!;
        expect(catalog.derived.map(item => item.name).sort()).toEqual(['First', 'Second']);
        expect(catalog.other).toEqual([]);
    });

    it('places derived rules in their substructure node', () => {
        const store = makeStore();
        store.setStructure({
            name: 'double',
            substructures: { left: { structure: 'category' } }
        });

        const { rule: axiom } = buildComposableEdgesRule();
        axiom.setIsAxiom(true);
        store.addDrawing('Ax', axiom, 'category');

        const { rule: derived } = buildComposableEdgesRule();
        derived.setProofTrace(trace('DerivedRule', ['Ax']));
        store.addDrawing('DerivedRule', derived, 'category');

        const catalog = store.getStructureCatalog('double')!;
        expect(catalog.derived).toEqual([]);
        expect(catalog.other).toEqual([]);
        const left = catalog.substructures[0];
        expect(left.axioms.map(item => item.name)).toEqual(['double.left.Ax']);
        expect(left.derived.map(item => item.name)).toEqual(['double.left.DerivedRule']);
    });

    it('keeps derived rules available for rule application', () => {
        const store = makeStore();

        const { rule: axiom } = buildComposableEdgesRule();
        axiom.setIsAxiom(true);
        store.addDrawing('Ax', axiom, 'category');

        const { rule: derived } = buildComposableEdgesRule();
        derived.setProofTrace(trace('DerivedRule', ['Ax']));
        store.addDrawing('DerivedRule', derived, 'category');

        const names = store.getStructureRuleNames('category', newSortStore());
        expect([...names].sort()).toEqual(['Ax', 'DerivedRule']);
    });
});
