import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import DrawingsStorePanel from './DrawingsStorePanel.svelte';
import { drawingStore, getDrawing, sortStore, ui } from './store.svelte.ts';
import { registerDefaultSorts } from '../test-support/buildDemo';
import { buildSecondOrderRule, buildComposableEdgesRule } from '../test-support/helpers';
import { PROOF_TRACE_VERSION } from '../proof_trace';

describe('DrawingsStorePanel reversible checkbox', () => {
    let component: ReturnType<typeof mount> | undefined;

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.drawingsStoreCollapsed = false;
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
    });

    function render(): void {
        component = mount(DrawingsStorePanel, { target: document.body });
        flushSync();
    }

    it('never renders a "Gen Reverse" button', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule(), 'category');
        render();

        expect(document.querySelector('.gen-reverse-btn')).toBeNull();
        expect(document.body.textContent).not.toContain('Gen Reverse');
    });

    it('shows a reversible checkbox only for a second-order rule row', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule(), 'category');
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('FO', rule, 'category');
        render();

        expect(document.querySelectorAll('.reversible-checkbox-label')).toHaveLength(1);
    });

    it('toggling the checkbox marks the rule reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule(), 'category');
        render();

        const checkbox = document.querySelector<HTMLInputElement>('.reversible-checkbox-label input');
        expect(checkbox).not.toBeNull();
        expect(checkbox!.checked).toBe(false);

        checkbox!.click();
        flushSync();

        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(true);
        expect(checkbox!.checked).toBe(true);
        expect(document.querySelector('.reversible-badge')).not.toBeNull();

        checkbox!.click();
        flushSync();

        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(false);
        expect(document.querySelector('.reversible-badge')).toBeNull();
    });

    it('renders 5 collapsible categories when a structure is selected', () => {
        drawingStore.setStructure({
            name: 'category',
            sorts: [
                { name: 'Vertex', data: { position: 'position' }, deps: {} },
                { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } }
            ]
        }, sortStore);
        ui.selectedStructure = 'category';

        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule, 'category');
        render();

        const categoryTitles = [...document.querySelectorAll('.drawing-category-title')]
            .map(el => el.textContent?.trim());
        expect(categoryTitles).toEqual([
            'Axioms (0)',
            'Additional assumptions (0)',
            'Definitions (0)',
            'Derived (0)',
            'Other drawings (1)'
        ]);
    });

    it('folds Axioms, Definitions, and Derived by default but keeps other categories open', () => {
        drawingStore.setStructure({
            name: 'category',
            sorts: [
                { name: 'Vertex', data: { position: 'position' }, deps: {} },
                { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } }
            ]
        }, sortStore);
        ui.selectedStructure = 'category';

        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule, 'category');
        render();

        const groups = [...document.querySelectorAll<HTMLDetailsElement>('.drawing-category-group')];
        const byTitle = new Map(groups.map(group => [
            group.querySelector('.drawing-category-title')?.textContent?.trim() ?? '',
            group
        ]));

        expect(byTitle.get('Axioms (0)')?.open).toBe(false);
        expect(byTitle.get('Additional assumptions (0)')?.open).toBe(true);
        expect(byTitle.get('Definitions (0)')?.open).toBe(false);
        expect(byTitle.get('Derived (0)')?.open).toBe(false);
        expect(byTitle.get('Other drawings (1)')?.open).toBe(true);
    });

    it('marking as axiom moves the drawing to Axioms section', () => {
        drawingStore.setStructure({ name: 'category' }, sortStore);
        ui.selectedStructure = 'category';

        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule, 'category');
        render();

        const axiomBtn = [...document.querySelectorAll<HTMLButtonElement>('.layer-btn')]
            .find(btn => btn.textContent?.trim() === 'Axiom');
        expect(axiomBtn).toBeDefined();

        axiomBtn!.click();
        flushSync();

        expect(drawingStore.getDrawing('Comp')!.drawing.isAxiom).toBe(true);
        const categoryTitles = [...document.querySelectorAll('.drawing-category-title')]
            .map(el => el.textContent?.trim());
        expect(categoryTitles).toEqual([
            'Axioms (1)',
            'Additional assumptions (0)',
            'Definitions (0)',
            'Derived (0)',
            'Other drawings (0)'
        ]);
        expect(document.querySelector('.axiom-badge')).not.toBeNull();
    });

    it('marking a second-order rule as definition moves it to Definitions section', () => {
        drawingStore.setStructure({ name: 'category' }, sortStore);
        ui.selectedStructure = 'category';

        drawingStore.addDrawing('SO', buildSecondOrderRule(), 'category');
        render();

        const checkbox = document.querySelector<HTMLInputElement>('.reversible-checkbox-label input');
        expect(checkbox).not.toBeNull();
        checkbox!.click();
        flushSync();

        expect(drawingStore.getDrawing('SO')!.drawing.isReversible).toBe(true);
        const categoryTitles = [...document.querySelectorAll('.drawing-category-title')]
            .map(el => el.textContent?.trim());
        expect(categoryTitles).toEqual([
            'Axioms (0)',
            'Additional assumptions (0)',
            'Definitions (1)',
            'Derived (0)',
            'Other drawings (0)'
        ]);
    });

    it('lists rules deducible from base rules under Derived', () => {
        drawingStore.setStructure({ name: 'category' }, sortStore);
        ui.selectedStructure = 'category';

        const { rule: axiom } = buildComposableEdgesRule();
        axiom.setIsAxiom(true);
        drawingStore.addDrawing('Ax', axiom, 'category');

        const { rule: derived } = buildComposableEdgesRule();
        derived.setProofTrace({
            version: PROOF_TRACE_VERSION,
            drawingName: 'DerivedRule',
            usedRuleNames: ['Ax'],
            steps: []
        });
        drawingStore.addDrawing('DerivedRule', derived, 'category');

        render();

        const categoryTitles = [...document.querySelectorAll('.drawing-category-title')]
            .map(el => el.textContent?.trim());
        expect(categoryTitles).toEqual([
            'Axioms (1)',
            'Additional assumptions (0)',
            'Definitions (0)',
            'Derived (1)',
            'Other drawings (0)'
        ]);

        const derivedSection = [...document.querySelectorAll('.drawing-category-group')]
            .find(group => group.querySelector('.drawing-category-title')?.textContent?.includes('Derived'));
        expect(derivedSection?.textContent).toContain('DerivedRule');
    });

    it('clicking Open on a substructure drawing switches to the base structure', () => {
        drawingStore.setStructure({ name: 'category' }, sortStore);
        const { rule } = buildComposableEdgesRule();
        rule.setIsAxiom(true);
        drawingStore.addDrawing('Comp', rule, 'category');

        drawingStore.setStructure({
            name: 'doublecategory',
            substructures: {
                vertical: { structure: 'category' }
            }
        }, sortStore);
        ui.selectedStructure = 'doublecategory';

        render();

        const openBtn = [...document.querySelectorAll<HTMLButtonElement>('.layer-btn')]
            .find(btn => btn.textContent?.includes('Open (category)'));
        expect(openBtn).toBeDefined();

        openBtn!.click();
        flushSync();

        expect(ui.selectedStructure).toBe('category');
        expect(ui.activeDrawingName).toBe('Comp');
    });
});

describe('DrawingsStorePanel Clear button', () => {
    let component: ReturnType<typeof mount> | undefined;

    beforeEach(() => {
        getDrawing().clear(true);
        drawingStore.clear();
        registerDefaultSorts(sortStore, drawingStore);
        drawingStore.addDrawing('Kept', buildSecondOrderRule(), 'category');
        ui.drawingsStoreCollapsed = false;
        ui.selectedStructure = 'category';
        ui.toasts = [];
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        vi.unstubAllGlobals();
        document.body.innerHTML = '';
        ui.selectedStructure = null;
        ui.toasts = [];
    });

    it('clears every drawing, structure, and sort in the workspace', () => {
        component = mount(DrawingsStorePanel, { target: document.body });
        flushSync();

        const clearBtn = document.querySelector<HTMLButtonElement>('.clear-btn');
        expect(clearBtn?.textContent).toContain('Clear');
        clearBtn!.click();
        flushSync();

        expect(drawingStore.getAllNames()).toEqual([]);
        expect(drawingStore.getStructures()).toEqual([]);
        expect(sortStore.getSort('category.Vertex')).toBeUndefined();
        expect(ui.selectedStructure).toBeNull();
    });
});
