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

describe('additional assumption scoping', () => {
    function makeScopedStore() {
        const store = makeStore();
        store.setStructure({
            name: 'double',
            substructures: {
                vertical: { structure: 'category' },
                horizontal: { structure: 'category' }
            }
        });

        const { rule } = buildComposableEdgesRule();
        store.addDrawing('RuleD', rule, 'category');
        return store;
    }

    it('does not propagate a base structure assumption to substructure instances', () => {
        const store = makeScopedStore();
        store.setAdditionalAssumption('RuleD', true);

        expect(store.isAdditionalAssumption('RuleD')).toBe(true);
        expect(store.isAdditionalAssumption('double.vertical.RuleD')).toBe(false);
        expect(store.isAdditionalAssumption('double.horizontal.RuleD')).toBe(false);

        const categoryCatalog = store.getStructureCatalog('category')!;
        expect(categoryCatalog.additionalAssumptions.map(item => item.name)).toEqual(['RuleD']);

        const doubleCatalog = store.getStructureCatalog('double')!;
        const vertical = doubleCatalog.substructures.find(sub => sub.name === 'vertical')!;
        const horizontal = doubleCatalog.substructures.find(sub => sub.name === 'horizontal')!;
        expect(vertical.additionalAssumptions).toEqual([]);
        expect(horizontal.additionalAssumptions).toEqual([]);
        expect(vertical.other.map(item => item.name)).toEqual(['double.vertical.RuleD']);
        expect(horizontal.other.map(item => item.name)).toEqual(['double.horizontal.RuleD']);

        expect(store.getStructureRuleNames('category', newSortStore()).has('RuleD')).toBe(true);
        const doubleNames = store.getStructureRuleNames('double', newSortStore());
        expect(doubleNames.has('double.vertical.RuleD')).toBe(false);
        expect(doubleNames.has('double.horizontal.RuleD')).toBe(false);
    });

    it('keeps assumptions on sibling substructure instances independent', () => {
        const store = makeScopedStore();
        store.setAdditionalAssumption('double.vertical.RuleD', true);

        expect(store.isAdditionalAssumption('RuleD')).toBe(false);
        expect(store.isAdditionalAssumption('double.vertical.RuleD')).toBe(true);
        expect(store.isAdditionalAssumption('double.horizontal.RuleD')).toBe(false);

        const categoryCatalog = store.getStructureCatalog('category')!;
        expect(categoryCatalog.additionalAssumptions).toEqual([]);
        expect(categoryCatalog.other.map(item => item.name)).toEqual(['RuleD']);

        const doubleCatalog = store.getStructureCatalog('double')!;
        const vertical = doubleCatalog.substructures.find(sub => sub.name === 'vertical')!;
        const horizontal = doubleCatalog.substructures.find(sub => sub.name === 'horizontal')!;
        expect(vertical.additionalAssumptions.map(item => item.name)).toEqual(['double.vertical.RuleD']);
        expect(horizontal.additionalAssumptions).toEqual([]);
        expect(vertical.other).toEqual([]);
        expect(horizontal.other.map(item => item.name)).toEqual(['double.horizontal.RuleD']);

        const doubleNames = store.getStructureRuleNames('double', newSortStore());
        expect(doubleNames.has('double.vertical.RuleD')).toBe(true);
        expect(doubleNames.has('double.horizontal.RuleD')).toBe(false);
        expect(store.getStructureRuleNames('category', newSortStore()).has('RuleD')).toBe(false);
    });
});
