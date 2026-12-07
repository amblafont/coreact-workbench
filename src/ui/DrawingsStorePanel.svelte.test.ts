import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import DrawingsStorePanel from './DrawingsStorePanel.svelte';
import { drawingStore, getDrawing, sortStore, ui } from './store.svelte.ts';
import { registerDefaultSorts } from '../demo/buildDemo';
import { buildSecondOrderRule, buildComposableEdgesRule } from '../demo/helpers';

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
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        render();

        expect(document.querySelector('.gen-reverse-btn')).toBeNull();
        expect(document.body.textContent).not.toContain('Gen Reverse');
    });

    it('shows a reversible checkbox only for a second-order rule row', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
        const { rule } = buildComposableEdgesRule();
        drawingStore.addDrawing('FO', rule);
        render();

        expect(document.querySelectorAll('.reversible-checkbox-label')).toHaveLength(1);
    });

    it('toggling the checkbox marks the rule reversible', () => {
        drawingStore.addDrawing('SO', buildSecondOrderRule());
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
});
