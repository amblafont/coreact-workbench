import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Inspector from './Inspector.svelte';
import {
    getDrawing,
    resetInteractionState,
    sortStore,
    startDraftForSort,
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
});
