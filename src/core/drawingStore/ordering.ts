import type { Drawing } from '../drawing.svelte.ts';
import { siblingNames } from './naming';
import type { DrawingStoreState } from './state';

export function canMoveDrawing(state: DrawingStoreState, name: string, delta: -1 | 1): boolean {
    if (!state.drawings.has(name)) {
        return false;
    }
    const siblings = siblingNames(state, name);
    const idx = siblings.indexOf(name);
    return idx !== -1 && idx + delta >= 0 && idx + delta < siblings.length;
}

export function moveDrawing(state: DrawingStoreState, name: string, delta: -1 | 1): void {
    if (!state.drawings.has(name)) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
    }
    const siblings = siblingNames(state, name);
    const idx = siblings.indexOf(name);
    const neighbourIdx = idx + delta;
    if (idx === -1 || neighbourIdx < 0 || neighbourIdx >= siblings.length) {
        return;
    }
    const names = Array.from(state.drawings.keys());
    const a = names.indexOf(name);
    const b = names.indexOf(siblings[neighbourIdx]);
    [names[a], names[b]] = [names[b], names[a]];
    // SvelteMap has no move operation: rebuild it in place so reactivity is
    // preserved (reassigning the field would not notify its readers).
    const entries = names.map(n => [n, state.drawings.get(n)!] as const);
    state.drawings.clear();
    for (const [n, drawing] of entries) {
        state.drawings.set(n, drawing);
    }
}

export function renameDrawing(state: DrawingStoreState, oldName: string, newName: string): Drawing {
    const drawing = state.drawings.get(oldName);
    if (!drawing) {
        throw new Error(`Consistency Check Failed: Drawing '${oldName}' does not exist.`);
    }
    const trimmed = newName.trim();
    if (!trimmed) {
        throw new Error("Consistency Check Failed: Drawing name cannot be empty.");
    }
    if (trimmed === oldName) {
        return drawing;
    }
    if (state.drawings.has(trimmed)) {
        throw new Error(`Consistency Check Failed: A drawing named '${trimmed}' already exists.`);
    }
    state.drawings.delete(oldName);
    state.drawings.set(trimmed, drawing);
    const m = state.meta.get(oldName);
    if (m) {
        state.meta.delete(oldName);
        state.meta.set(trimmed, m);
    }
    if (state.proved.has(oldName)) {
        const p = state.proved.get(oldName)!;
        state.proved.delete(oldName);
        state.proved.set(trimmed, p);
    }
    if (state.drawingStructures.has(oldName)) {
        const s = state.drawingStructures.get(oldName)!;
        state.drawingStructures.delete(oldName);
        state.drawingStructures.set(trimmed, s);
    }
    if (state.additionalAssumptions.has(oldName)) {
        state.additionalAssumptions.delete(oldName);
        state.additionalAssumptions.add(trimmed);
    }
    for (const [childName, child] of Array.from(state.meta.entries())) {
        if (child.parentName === oldName) {
            state.meta.set(childName, { parentName: trimmed });
        }
    }
    return drawing;
}

export function deleteDrawing(state: DrawingStoreState, name: string): boolean {
    const children: string[] = [];
    for (const [childName, child] of state.meta) {
        if (child.parentName === name) {
            children.push(childName);
        }
    }
    for (const childName of children) {
        deleteDrawing(state, childName);
    }
    const removed = state.drawings.delete(name);
    state.meta.delete(name);
    state.proved.delete(name);
    state.drawingStructures.delete(name);
    state.additionalAssumptions.delete(name);
    return removed;
}

export function setDrawingParent(state: DrawingStoreState, name: string, parentName: string): void {
    if (!state.drawings.has(name)) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
    }
    state.meta.set(name, { parentName });
}

export function clear(state: DrawingStoreState): void {
    state.drawings.clear();
    state.meta.clear();
    state.proved.clear();
    state.structures.clear();
    state.drawingStructures.clear();
    state.additionalAssumptions.clear();
}
