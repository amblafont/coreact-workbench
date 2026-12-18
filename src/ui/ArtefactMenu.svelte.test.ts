import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ArtefactMenu from './ArtefactMenu.svelte';
import {
    drawingStore,
    equalityChildren,
    getDrawing,
    resetInteractionState,
    setSelectedStructure,
    sortStore,
    startDraftForSort,
    startPathPicking,
    pickDraftDependency,
    toggleEqualityExtend,
    ui
} from './store.svelte.ts';
import { registerDefaultSorts } from '../test-support/buildDemo';
import { buildComposableEdgesRule, makeDrawing, makeEdge, makeVertex } from '../test-support/helpers';

describe('artefact menu sort filter', () => {
    let component: ReturnType<typeof mount> | undefined;

    function buildDrawing(): { v0: ReturnType<typeof makeVertex>; v1: ReturnType<typeof makeVertex> } {
        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        makeEdge(getDrawing(), 'e', v0, v1);
        return { v0, v1 };
    }

    function render(): void {
        component = mount(ArtefactMenu, { target: document.body });
        flushSync();
    }

    function typeInSortFilter(text: string): void {
        const input = document.querySelector<HTMLInputElement>('#artefact-sort-filter-input');
        expect(input).not.toBeNull();
        input!.value = text;
        input!.dispatchEvent(new Event('input', { bubbles: true }));
        flushSync();
    }

    function setConstructibleOnly(checked: boolean): void {
        const input = document.querySelector<HTMLInputElement>('.sort-filter-checkbox input');
        expect(input).not.toBeNull();
        input!.checked = checked;
        input!.dispatchEvent(new Event('change', { bubbles: true }));
        flushSync();
    }

    function sortHeaders(): string[] {
        return [...document.querySelectorAll('h3 > span:first-child')]
            .map(span => (span.textContent ?? '').replace(/\s*\(\d+\)$/, ''));
    }

    beforeEach(() => {
        sortStore.clear();
        drawingStore.clear();
        registerDefaultSorts(sortStore, drawingStore);
        drawingStore.syncStructureSorts(sortStore);
        getDrawing().clear(true);
        resetInteractionState();
        ui.artefactSortFilter = '*';
        ui.constructibleSortsOnly = true;
        ui.selectedStructure = null;
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        resetInteractionState();
        ui.artefactSortFilter = '*';
        ui.constructibleSortsOnly = true;
        ui.selectedStructure = null;
    });

    it('starts with "*" and shows only sorts used by the drawing when cleared', () => {
        buildDrawing();
        render();

        expect(document.querySelector<HTMLInputElement>('#artefact-sort-filter-input')?.value).toBe('*');
        typeInSortFilter('');

        expect(sortHeaders()).toEqual(['Equality', 'Vertex', 'Edge']);
    });

    it('checks the constructible filter by default and hides sorts whose dependencies are missing', () => {
        render();

        expect(document.querySelector<HTMLInputElement>('.sort-filter-checkbox input')?.checked).toBe(true);
        expect(sortHeaders()).toEqual(['Equality', 'Vertex']);

        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        flushSync();

        // Edge needs a Vertex, but Triangle still needs an Edge.
        expect(sortHeaders()).toEqual(['Equality', 'Vertex', 'Edge']);

        makeEdge(getDrawing(), 'e', v0, v1);
        flushSync();

        expect(sortHeaders()).toEqual(sortStore.getAllSorts().map(sort => sort.localName ?? sort.name));
    });

    it('lists non-constructible sorts when the checkbox is unchecked', () => {
        makeVertex(getDrawing(), 'v0');
        makeVertex(getDrawing(), 'v1');
        render();

        typeInSortFilter('*');
        // Vertex is present, so Edge is constructible, but Triangle (which
        // needs an Edge) is not.
        expect(sortHeaders()).toEqual(['Equality', 'Vertex', 'Edge']);

        setConstructibleOnly(false);

        expect(sortHeaders()).toEqual(sortStore.getAllSorts().map(sort => sort.localName ?? sort.name));
    });

    it('combines the checkbox with the textbox filter', () => {
        render();
        typeInSortFilter('triangle');
        expect(sortHeaders()).toEqual(['Equality']);

        setConstructibleOnly(false);
        expect(sortHeaders()).toEqual(['Equality', 'Triangle']);
    });

    it('lists every sort with "*", including unused ones', () => {
        buildDrawing();
        render();

        typeInSortFilter('  *  ');

        expect(sortHeaders()).toEqual(sortStore.getAllSorts().map(sort => sort.localName ?? sort.name));
    });

    it('limits the sort list to the selected structure', () => {
        const axiom = makeDrawing();
        const v0 = makeVertex(axiom, 'rv0');
        const v1 = makeVertex(axiom, 'rv1');
        makeEdge(axiom, 're', v0, v1);
        axiom.addLayer('conclusion', 'Conclusion', 'root');
        axiom.setIsRule(true);
        drawingStore.addDrawing('EdgesAxiom', axiom, 'category');
        drawingStore.setStructure({
            name: 'Edges',
            sorts: [
                { name: 'Vertex', copyOf: 'Vertex' },
                { name: 'Edge', copyOf: 'Edge' }
            ]
        }, sortStore);

        buildDrawing();
        render();
        setConstructibleOnly(false);
        expect(sortHeaders()).toContain('Triangle');

        setSelectedStructure('Edges');
        flushSync();

        expect(sortHeaders()).toEqual(['Equality', 'Vertex', 'Edge']);
    });

    it('groups sorts by substructure inside a selected structure', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule, 'category');
        drawingStore.setStructure({
            name: 'doublecategory',
            sorts: [{ name: 'Vertex', copyOf: 'category.Vertex' }],
            substructures: {
                vertical: { structure: 'category', remap: { 'Vertex': 'Vertex' } },
                horizontal: { structure: 'category', remap: { 'Vertex': 'Vertex' } }
            }
        }, sortStore);

        buildDrawing();
        render();
        setConstructibleOnly(false);

        setSelectedStructure('doublecategory');
        flushSync();

        // Substructure group headers
        const subTitles = [...document.querySelectorAll('.substructure-group-title')]
            .map(el => el.textContent?.trim());
        expect(subTitles).toEqual(['vertical', 'horizontal']);

        // All visible sorts under their headers
        expect(sortHeaders()).toContain('Equality');
        expect(sortHeaders()).toContain('Vertex');
        expect(sortHeaders()).toContain('Edge');
    });

    it('groups substructure sorts by structure and substructure when no structure is selected', () => {
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('Comp', rule, 'category');
        drawingStore.setStructure({
            name: 'doublecategory',
            sorts: [{ name: 'Vertex', copyOf: 'category.Vertex' }],
            substructures: {
                vertical: { structure: 'category', remap: { 'Vertex': 'Vertex' } },
                horizontal: { structure: 'category', remap: { 'Vertex': 'Vertex' } }
            }
        }, sortStore);

        buildDrawing();
        render();
        setConstructibleOnly(false);

        // Outside any structure
        const structTitles = [...document.querySelectorAll('.structure-group-title')]
            .map(el => el.textContent?.trim());
        expect(structTitles).toEqual(['category', 'doublecategory']);

        const subTitles = [...document.querySelectorAll('.substructure-group-title')]
            .map(el => el.textContent?.trim());
        expect(subTitles).toEqual(['vertical', 'horizontal']);
    });

    it('matches sort names by case-insensitive substring, including unused sorts', () => {
        buildDrawing();
        render();

        typeInSortFilter('VERTEX');
        expect(sortHeaders()).toEqual(['Equality', 'Vertex']);

        typeInSortFilter('square');
        expect(sortHeaders()).toEqual(['Equality', 'Square']);
        expect(document.querySelector('h3 > span')?.parentElement?.textContent).toContain('Equality (0)');
    });

    it('never hides equality artefacts behind the sort filter', () => {
        const { v0, v1 } = buildDrawing();
        getDrawing().newEqualityArtefact([v0, v1], 'root');
        render();

        typeInSortFilter('square');

        expect(sortHeaders()).toEqual(['Equality', 'Square']);
        expect([...document.querySelectorAll('.node-label')].some(el => el.textContent?.includes('v0 = v1'))).toBe(true);
    });

    it('ignores both filters while picking a dependency', () => {
        render();
        const squareSort = sortStore.getSort('category.Square')!;
        startDraftForSort(squareSort);
        flushSync();

        typeInSortFilter('Square');

        // Edge has no artefacts, so it is not constructible, but it is the
        // dependency that must be picked for Square.
        expect(sortHeaders()).toEqual(['Edge']);
    });

    it('ignores the filter while extending an equality', () => {
        const { v0, v1 } = buildDrawing();
        const equality = getDrawing().newEqualityArtefact([v0, v1], 'root');
        render();
        toggleEqualityExtend(equality);
        flushSync();

        typeInSortFilter('Square');

        expect(sortHeaders()).toEqual(['Equality', 'Vertex']);
    });

    it('shows the chain content sort during path picking so path elements can be selected', () => {
        sortStore.newSort('category.Path', { left: 'category.Vertex', right: 'category.Vertex' }, {}, () => null, undefined, [], {
            contentSortName: 'category.Edge',
            leftDepKey: 'source',
            rightDepKey: 'target'
        });
        sortStore.newSort('category.PathTriangle', { f: 'category.Path', g: 'category.Path', h: 'category.Path' }, {}, () => null, undefined, [
            'f.left = h.left',
            'f.right = g.left',
            'g.right = h.right'
        ]);

        const drawing = getDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        makeEdge(drawing, 'e', v0, v1);

        const triSort = sortStore.getSort('category.PathTriangle')!;
        startDraftForSort(triSort);
        startPathPicking('f');
        render();

        // Path picking should expose the content sort (Edge) and the chain sort (Path),
        // but not unrelated sorts like Vertex or Triangle.
        const headers = sortHeaders();
        expect(headers).toContain('Edge');
        expect(headers.some(h => h === 'Path' || h.endsWith('.Path'))).toBe(true);
        expect(headers).not.toContain('Vertex');
        expect(headers).not.toContain('Triangle');

        // The actual edge artefact is selectable in the menu.
        expect(document.body.textContent).toContain('e (');

        // A hint guides the user.
        expect(document.querySelector('.path-picking-hint')?.textContent).toContain('Edge');
    });

    function setupChainSorts(): void {
        sortStore.newSort('category.Path', { left: 'category.Vertex', right: 'category.Vertex' }, {}, () => null, undefined, [], {
            contentSortName: 'category.Edge',
            leftDepKey: 'source',
            rightDepKey: 'target'
        });
        sortStore.newSort('category.PathTriangle', { f: 'category.Path', g: 'category.Path', h: 'category.Path' }, {}, () => null, undefined, [
            'f.left = h.left',
            'f.right = g.left',
            'g.right = h.right'
        ]);
    }

    it('hides path elements that do not connect to the previous element', () => {
        setupChainSorts();
        const drawing = getDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const x0 = makeVertex(drawing, 'x0');
        const x1 = makeVertex(drawing, 'x1');
        const e1 = makeEdge(drawing, 'e1', v0, v1);
        makeEdge(drawing, 'eBad', x0, x1);
        makeEdge(drawing, 'eOk', v1, v2);

        startDraftForSort(sortStore.getSort('category.PathTriangle')!);
        startPathPicking('f');
        pickDraftDependency(e1);
        render();

        // e1 was already picked, eBad is not contiguous, only eOk can extend the path.
        const labels = [...document.querySelectorAll('.node-label')].map(el => el.textContent ?? '');
        expect(labels.some(label => label.includes('eBad'))).toBe(false);
        expect(labels.some(label => label.includes('eOk'))).toBe(true);
    });

    it('shows a hint when no path element can extend the path', () => {
        setupChainSorts();
        const drawing = getDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const x0 = makeVertex(drawing, 'x0');
        const x1 = makeVertex(drawing, 'x1');
        const e1 = makeEdge(drawing, 'e1', v0, v1);
        makeEdge(drawing, 'eBad', x0, x1);

        startDraftForSort(sortStore.getSort('category.PathTriangle')!);
        startPathPicking('f');
        pickDraftDependency(e1);
        render();

        const labels = [...document.querySelectorAll('.node-label')].map(el => el.textContent ?? '');
        expect(labels.some(label => label.includes('eBad'))).toBe(false);
        expect([...document.querySelectorAll('.path-picking-hint')]
            .some(el => (el.textContent ?? '').includes('No compatible path elements'))).toBe(true);
    });
});

describe('equality merge panel', () => {
    let component: ReturnType<typeof mount> | undefined;

    function render(): void {
        component = mount(ArtefactMenu, { target: document.body });
        flushSync();
    }

    function makeVertices(...labels: string[]): ReturnType<ReturnType<typeof getDrawing>['newArtefact']>[] {
        return labels.map(label => getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label }, 'root'));
    }

    function openPanel(): void {
        const button = document.querySelector<HTMLElement>('[title="Merge equalised artefacts"]');
        expect(button).not.toBeNull();
        button!.click();
        flushSync();
    }

    function rows(): HTMLLabelElement[] {
        return [...document.querySelectorAll<HTMLLabelElement>('.eq-merge-row')];
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        drawingStore.clear();
        getDrawing().clear(true);
        resetInteractionState();
        ui.artefactSortFilter = '*';
        ui.constructibleSortsOnly = true;
        ui.toasts = [];
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        resetInteractionState();
        ui.artefactSortFilter = '*';
        ui.constructibleSortsOnly = true;
        ui.toasts = [];
    });

    it('opens a checklist for two dependencies and lets the user keep either one', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        getDrawing().newEqualityArtefact([v0, v1], 'root');
        render();

        openPanel();

        expect(document.querySelector('.eq-merge-panel')).not.toBeNull();
        expect(rows()).toHaveLength(2);
        expect(ui.equalityMergeSurvivor).toBe(v0.id);

        const radio = rows()[1].querySelector<HTMLInputElement>('input[type="radio"]')!;
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
        flushSync();
        expect(ui.equalityMergeSurvivor).toBe(v1.id);

        const merge = document.querySelector<HTMLButtonElement>('.eq-merge-confirm')!;
        expect(merge.disabled).toBe(false);
        merge.click();
        flushSync();

        expect(getDrawing().getArtefacts()).not.toContain(v0);
        expect(getDrawing().getArtefacts()).toContain(v1);
        expect(document.querySelector('.eq-merge-panel')).toBeNull();
    });

    it('shows all dependencies for more than two and merges only the checked ones', () => {
        const [v0, v1, v2] = makeVertices('v0', 'v1', 'v2');
        const eq = getDrawing().newEqualityArtefact([v0, v1, v2], 'root');
        render();

        openPanel();

        expect(rows()).toHaveLength(3);
        expect(ui.equalityMergeSelection.size).toBe(3);

        rows()[2].querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        flushSync();

        expect(ui.equalityMergeSelection.has(v2.id)).toBe(false);
        expect(rows()[2].querySelector<HTMLInputElement>('input[type="radio"]')!.disabled).toBe(true);

        const merge = document.querySelector<HTMLButtonElement>('.eq-merge-confirm')!;
        expect(merge.disabled).toBe(false);
        merge.click();
        flushSync();

        expect(getDrawing().getArtefacts()).not.toContain(v1);
        expect(getDrawing().getArtefacts()).toContain(v2);
        expect(equalityChildren(eq).map(a => a.data.label).sort()).toEqual(['v1, v0', 'v2']);
    });

    it('disables merging and explains why when the checked dependencies differ', () => {
        const v0 = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v0Alt = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0Alt' }, 'root');
        const v1 = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        getDrawing().newEqualityArtefact([v0, v0Alt], 'root');
        const e0 = getDrawing().newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e0' }, 'root');
        const e0Alt = getDrawing().newArtefact('category.Edge', { source: v0Alt, target: v1 }, { width: 2, bend: 0, label: 'e0Alt' }, 'root');
        getDrawing().newEqualityArtefact([e0, e0Alt], 'root');
        render();

        // Open the edge equality's panel, not the vertex equality's one.
        const panels = document.querySelectorAll<HTMLElement>('[title="Merge equalised artefacts"]');
        panels[1].click();
        flushSync();

        expect(document.querySelector('.eq-merge-error')?.textContent).toContain('dependencies differ');
        expect(document.querySelector<HTMLButtonElement>('.eq-merge-confirm')!.disabled).toBe(true);
    });
});

