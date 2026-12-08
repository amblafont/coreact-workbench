import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushSync } from 'svelte';
import { ui, pushToast, dismissToast } from './state.svelte.ts';

describe('toasts', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        ui.toasts = [];
    });

    it('pushes a toast with unique ids', () => {
        pushToast('error', 'boom');
        expect(ui.toasts).toHaveLength(1);
        expect(ui.toasts[0].kind).toBe('error');
        expect(ui.toasts[0].message).toBe('boom');
        pushToast('error', 'again');
        expect(ui.toasts).toHaveLength(2);
        expect(ui.toasts[0].id).not.toBe(ui.toasts[1].id);
    });

    it('dismisses a toast by id', () => {
        pushToast('info', 'hi');
        const id = ui.toasts[0].id;
        dismissToast(id);
        expect(ui.toasts).toEqual([]);
    });

    it('auto-dismisses after the kind-specific delay', () => {
        pushToast('info', 'hi');
        vi.advanceTimersByTime(3999);
        expect(ui.toasts).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(ui.toasts).toEqual([]);
    });
});

describe('draft preview reactivity (ui.draftArtefact)', () => {
    it('is tracked by an effect the way the canvas redraw reads it', () => {
        ui.draftArtefact = null;
        let seen: string | null = null;
        const readSeen = () => seen;
        const cleanup = $effect.root(() => {
            $effect(() => {
                seen = ui.draftArtefact?.sortName ?? null;
            });
        });
        flushSync();
        expect(readSeen()).toBeNull();

        ui.draftArtefact = { sortName: 'Vertex', dependencies: {}, data: {}, layerId: 'root' };
        flushSync();
        expect(readSeen()).toBe('Vertex');

        ui.draftArtefact = null;
        flushSync();
        expect(readSeen()).toBeNull();
        cleanup();
    });
});
