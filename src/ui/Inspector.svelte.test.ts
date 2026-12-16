import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Inspector from './Inspector.svelte';
import {
    getDrawing,
    resetInteractionState,
    sortStore,
    startDraftForSort,
    pickDraftDependency,
    ui
} from './store.svelte.ts';
import { registerDefaultSorts } from '../test-support/buildDemo';

describe('Inspector draft dependency on-the-fly UI', () => {
    let component: ReturnType<typeof mount> | undefined;

    beforeEach(() => {
        document.body.innerHTML = '';
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        resetInteractionState();
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        resetInteractionState();
    });

    function render(): void {
        component = mount(Inspector, { target: document.body });
        flushSync();
    }

    it('renders "+ New <Sort>" buttons for draft dependencies and allows creating on the fly', () => {
        const edgeSort = sortStore.getSort('category.Edge')!;
        startDraftForSort(edgeSort);
        render();

        // Check new dependency buttons
        const newDepButtons = [...document.querySelectorAll<HTMLButtonElement>('.new-dep-btn')];
        expect(newDepButtons.length).toBeGreaterThanOrEqual(2);
        expect(newDepButtons[0].textContent?.trim()).toBe('+ New category.Vertex');

        // Click "+ New category.Vertex" for source
        newDepButtons[0].click();
        flushSync();

        // Now in nested draft for Vertex
        expect(ui.draftArtefact?.sortName).toBe('category.Vertex');
        expect(ui.draftStack).toHaveLength(1);

        // Breadcrumb should be displayed
        const breadcrumb = document.querySelector('.draft-stack-breadcrumb');
        expect(breadcrumb).not.toBeNull();
        expect(breadcrumb?.textContent).toContain('category.Edge.source');
        expect(breadcrumb?.textContent).toContain('category.Vertex');

        // Cancel button now says "Back"
        const backBtn = document.querySelector<HTMLButtonElement>('.btn-cancel');
        expect(backBtn?.textContent?.trim()).toBe('Back');

        // Clicking Validate on the vertex validates and returns to Edge
        const validateBtn = document.querySelector<HTMLButtonElement>('.btn-validate');
        expect(validateBtn).not.toBeNull();
        expect(validateBtn?.disabled).toBe(false);
        validateBtn!.click();
        flushSync();

        // Should return to Edge draft with source filled
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.dependencies['source']).toBeDefined();
        expect(ui.draftStack).toHaveLength(0);

        // Cancel button is now "Cancel" again
        const cancelBtn = document.querySelector<HTMLButtonElement>('.btn-cancel');
        expect(cancelBtn?.textContent?.trim()).toBe('Cancel');
    });

    it('returns to parent draft when clicking "Back"', () => {
        const edgeSort = sortStore.getSort('category.Edge')!;
        startDraftForSort(edgeSort);
        render();

        const newDepBtn = document.querySelector<HTMLButtonElement>('.new-dep-btn');
        newDepBtn!.click();
        flushSync();

        expect(ui.draftStack).toHaveLength(1);

        const backBtn = document.querySelector<HTMLButtonElement>('.btn-cancel');
        backBtn!.click();
        flushSync();

        expect(ui.draftStack).toHaveLength(0);
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.dependencies['source']).toBeUndefined();
    });

    it('supports path picking for chain-typed dependency slots', () => {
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
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'v3' }, 'root');
        const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, label: 'e1' }, 'root');
        const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { width: 2, label: 'e2' }, 'root');

        const triSort = sortStore.getSort('category.PathTriangle')!;
        startDraftForSort(triSort);
        render();

        // Check that "Pick path" button is rendered
        const pickPathBtn = document.querySelector<HTMLButtonElement>('.pick-path-btn');
        expect(pickPathBtn).not.toBeNull();
        expect(pickPathBtn?.textContent?.trim()).toBe('Pick path');

        // Click "Pick path" for f
        pickPathBtn!.click();
        flushSync();

        expect(ui.pathPickingFor).toBe('f');
        expect(document.querySelector('.chain-path-box')).not.toBeNull();

        // Pick e1 then e2 via pickDraftDependency
        pickDraftDependency(e1);
        flushSync();
        expect(ui.pathAccumulator).toEqual([e1]);

        // Attempting to pick an edge that does not connect (e.g. from v1 to v2 again, when looking for v2 -> ...)
        pickDraftDependency(e1);
        flushSync();
        expect(ui.pathAccumulator).toEqual([e1]); // not added

        pickDraftDependency(e2);
        flushSync();
        expect(ui.pathAccumulator).toEqual([e1, e2]);

        expect(document.querySelector('.chain-path-summary')?.textContent).toContain('e1 → e2');

        // Click Done
        const doneBtn = [...document.querySelectorAll<HTMLButtonElement>('.chain-path-box button')].find(b => b.textContent?.trim() === 'Done')!;
        expect(doneBtn.disabled).toBe(false);
        doneBtn.click();
        flushSync();

        // Path f is committed
        expect(ui.pathPickingFor).toBeNull();
        expect(ui.draftArtefact?.dependencies['f']).toBeDefined();
        const buttonText = document.querySelector('#draft-dep-f')?.textContent;
        expect(buttonText).toContain('e1 → e2');

        // Button now offers "Re-pick path"
        expect(document.querySelector('.pick-path-btn')?.textContent?.trim()).toBe('Re-pick path');
    });
});
