import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Artefact } from '../index.svelte.ts';
import Canvas from './Canvas.svelte';
import { drawingStore, getDrawing, selectArtefactToInspect, sortStore, ui, toggleRuleFilterArtefact } from './store.svelte.ts';
import { registerDefaultSorts } from '../test-support/buildDemo';
import { makeVertex } from '../test-support/helpers';

describe('Canvas artefact filter overlay', () => {
    let component: ReturnType<typeof mount> | undefined;
    let v0: Artefact;
    let v1: Artefact;

    function opacity(art: Artefact): string | null {
        return art.svgElement?.node()?.getAttribute('opacity') ?? null;
    }

    function render(): void {
        component = mount(Canvas, { target: document.body });
        flushSync();
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
        v0 = makeVertex(getDrawing(), 'v0');
        v1 = makeVertex(getDrawing(), 'v1');
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
    });

    it('highlights picked artefacts only while picking and hovering the canvas', () => {
        render();
        const svg = document.querySelector<SVGSVGElement>('#canvas')!;

        ui.ruleFilterPicking = true;
        flushSync();
        svg.dispatchEvent(new Event('pointerenter'));
        flushSync();
        expect(opacity(v0)).toBeNull();

        toggleRuleFilterArtefact(v0);
        flushSync();
        expect(opacity(v0)).toBe('1');
        expect(opacity(v1)).toBe('0.5');

        // Swapping the single selection must update the overlay immediately.
        toggleRuleFilterArtefact(v1);
        toggleRuleFilterArtefact(v0);
        flushSync();
        expect(opacity(v0)).toBe('0.5');
        expect(opacity(v1)).toBe('1');

        ui.ruleFilterPicking = false;
        flushSync();
        expect(opacity(v0)).toBeNull();
        expect(opacity(v1)).toBeNull();

        svg.dispatchEvent(new Event('pointerleave'));
        flushSync();
    });
});

describe('Canvas right-click move', () => {
    let component: ReturnType<typeof mount> | undefined;
    let v0: Artefact;

    function render(): void {
        component = mount(Canvas, { target: document.body });
        flushSync();
    }

    function stubSvgPointApi(svg: SVGSVGElement, world: SVGGElement): void {
        const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => identity };
        (svg as any).createSVGPoint = () => ({
            x: 0,
            y: 0,
            matrixTransform() {
                return { x: this.x, y: this.y };
            }
        });
        (svg as any).getScreenCTM = () => identity;
        (world as any).getScreenCTM = () => identity;
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.positionPicker = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
        v0 = makeVertex(getDrawing(), 'v0');
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.positionPicker = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
    });

    it('moves the selected single-position artefact on right-click and cancels the event', () => {
        render();
        selectArtefactToInspect(v0);
        flushSync();

        const svg = document.querySelector<SVGSVGElement>('#canvas')!;
        const world = svg.querySelector<SVGGElement>('g')!;
        stubSvgPointApi(svg, world);

        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 340 });
        svg.dispatchEvent(event);
        flushSync();

        expect(v0.data.position).toEqual([120, 340]);
        expect(event.defaultPrevented).toBe(true);
    });

    it('leaves the native context menu alone when nothing can be moved', () => {
        render();
        const svg = document.querySelector<SVGSVGElement>('#canvas')!;
        const world = svg.querySelector<SVGGElement>('g')!;
        stubSvgPointApi(svg, world);

        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 60 });
        svg.dispatchEvent(event);
        flushSync();

        expect(v0.data.position).toEqual([0, 0]);
        expect(event.defaultPrevented).toBe(false);
    });
});

describe('Canvas artefact click/hover selection', () => {
    let component: ReturnType<typeof mount> | undefined;
    let v0: Artefact;
    let v1: Artefact;

    function opacity(art: Artefact): string | null {
        return art.svgElement?.node()?.getAttribute('opacity') ?? null;
    }

    function render(): void {
        component = mount(Canvas, { target: document.body });
        flushSync();
    }

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.positionPicker = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
        ui.mergeHoverArtefact = null;
        v0 = makeVertex(getDrawing(), 'v0');
        v1 = makeVertex(getDrawing(), 'v1');
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.ruleFilterArtefacts.clear();
        ui.ruleFilterPicking = false;
        ui.inspectedArtefact = null;
        ui.positionPicker = null;
        ui.focusedLayerId = null;
        ui.menuHoverArtefact = null;
        ui.ruleHoverArtefacts = null;
        ui.mergeMode = false;
        ui.mergeHoverArtefact = null;
    });

    it('clicking a canvas artefact selects and deselects it', () => {
        render();
        const node = v0.svgElement!.node() as SVGGElement;
        node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        flushSync();
        expect(ui.inspectedArtefact).toBe(v0);

        node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        flushSync();
        expect(ui.inspectedArtefact).toBeNull();
    });

    it('hovering a canvas artefact previews it without redrawing selection', () => {
        render();
        const node0 = v0.svgElement!.node() as SVGGElement;
        const node1 = v1.svgElement!.node() as SVGGElement;

        node0.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }));
        flushSync();
        expect(ui.menuHoverArtefact).toBe(v0);
        expect(opacity(v0)).toBe('1');
        expect(opacity(v1)).toBe('0.5');

        node0.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
        flushSync();
        expect(ui.menuHoverArtefact).toBeNull();
        // no inspected/hover -> overlay cleared back to default
        expect(opacity(v0)).toBeNull();
        expect(opacity(v1)).toBeNull();

        // hovering a different artefact works too
        node1.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }));
        flushSync();
        expect(ui.menuHoverArtefact).toBe(v1);
        expect(opacity(v0)).toBe('0.5');
        expect(opacity(v1)).toBe('1');
    });

    it('canvas click participates in rule-filter picking mode', () => {
        render();
        ui.ruleFilterPicking = true;
        flushSync();
        const node = v0.svgElement!.node() as SVGGElement;
        node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        flushSync();
        expect(ui.ruleFilterArtefacts.has(v0)).toBe(true);
        expect(ui.inspectedArtefact).toBeNull();
    });
});
