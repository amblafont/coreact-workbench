import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Artefact } from '../index.svelte.ts';
import Canvas from './Canvas.svelte';
import { drawingStore, getDrawing, sortStore, ui } from './store.svelte.ts';
import { registerDefaultSorts } from '../test-support/buildDemo';
import { makeVertex } from '../test-support/helpers';

const STRUCTURAL_SORT = 'HeaderStructural';
const STRUCTURAL_LAYER = 'header-structural-layer';

describe('Canvas header box', () => {
    let component: ReturnType<typeof mount> | undefined;

    function render(): void {
        component = mount(Canvas, { target: document.body });
        flushSync();
    }

    function categories(): HTMLElement[] {
        return [...document.querySelectorAll<HTMLElement>('.canvas-header-category')];
    }

    function bullets(): HTMLButtonElement[] {
        return [...document.querySelectorAll<HTMLButtonElement>('.canvas-header-bullet')];
    }

    function opacity(art: Artefact): string | null {
        return art.svgElement?.node()?.getAttribute('opacity') ?? null;
    }

    function resetInteraction(): void {
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        sortStore.removeSort(STRUCTURAL_SORT);
        getDrawing().clear(true);
        drawingStore.clear();
        resetInteraction();
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        sortStore.removeSort(STRUCTURAL_SORT);
        getDrawing().clear(true);
        drawingStore.clear();
        resetInteraction();
    });

    it('lists one category per implementation-less sort and one bullet per artefact', () => {
        sortStore.newSort(STRUCTURAL_SORT, {}, {}, () => null);
        getDrawing().addLayer(STRUCTURAL_LAYER, 'Structural', 'root', '#ff0000', false);
        getDrawing().newArtefact(STRUCTURAL_SORT, {}, { label: 's0' }, STRUCTURAL_LAYER);
        getDrawing().newArtefact(STRUCTURAL_SORT, {}, { label: 's1' }, STRUCTURAL_LAYER);

        render();

        const box = document.querySelector<HTMLElement>('.canvas-header-box');
        expect(box).not.toBeNull();
        expect(categories()).toHaveLength(1);
        expect(categories()[0].textContent).toContain(STRUCTURAL_SORT);
        expect(bullets()).toHaveLength(2);

        // Implemented sorts present in the drawing must not get a category.
        expect(categories().map(category => category.textContent)).not.toContain('category.Vertex');

        const style = bullets()[0].getAttribute('style') ?? '';
        expect(style).toMatch(/#ff0000|rgb\(255,\s*0,\s*0\)/);
    });

    it('highlights the artefact and its transitive dependencies on bullet hover', () => {
        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        sortStore.newSort(STRUCTURAL_SORT, { v: 'category.Vertex' }, {}, () => null);
        getDrawing().newArtefact(STRUCTURAL_SORT, { v: v0 }, { label: 's0' }, 'root');

        render();
        expect(bullets()).toHaveLength(1);
        expect(opacity(v0)).toBeNull();
        expect(opacity(v1)).toBeNull();

        const bullet = bullets()[0];
        bullet.dispatchEvent(new Event('mouseenter'));
        flushSync();

        expect(opacity(v0)).toBe('1');
        expect(opacity(v1)).toBe('0.5');

        bullet.dispatchEvent(new Event('mouseleave'));
        flushSync();

        expect(opacity(v0)).toBeNull();
        expect(opacity(v1)).toBeNull();
    });

    it('is hidden when every present sort has a drawing implementation', () => {
        makeVertex(getDrawing(), 'v0');

        render();

        expect(document.querySelector('.canvas-header-box')).toBeNull();
        expect(bullets()).toHaveLength(0);
    });

    it('does not list chain sorts whose content sort has a drawing implementation', () => {
        const v0 = makeVertex(getDrawing(), 'v0');
        const v1 = makeVertex(getDrawing(), 'v1');
        sortStore.newSort(
            'category.Path',
            { left: 'category.Vertex', right: 'category.Vertex' },
            {},
            () => null,
            undefined,
            [],
            { contentSortName: 'category.Edge', leftDepKey: 'source', rightDepKey: 'target' }
        );
        getDrawing().newArtefact('category.Path', { left: v0, right: v1 }, { width: 2, bend: 0 }, 'root');

        render();

        expect(document.querySelector('.canvas-header-box')).toBeNull();
        expect(bullets()).toHaveLength(0);
    });
});
