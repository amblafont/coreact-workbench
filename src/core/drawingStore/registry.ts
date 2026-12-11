import type { Drawing } from '../drawing.svelte.ts';
import type { DrawingStoreEntry } from './types';
import {
    entryFor,
    requireStructureName,
    type DrawingStoreState
} from './state';

export function findDrawingEntry(state: DrawingStoreState, name: string): DrawingStoreEntry | undefined {
    let drawing = state.drawings.get(name);
    let actualName = name;
    if (!drawing) {
        for (const [key, d] of state.drawings) {
            const sName = state.drawingStructures.get(key);
            const local = sName && key.startsWith(`${sName}.`) ? key.slice(sName.length + 1) : key;
            if (local === name || key.endsWith(`.${name}`) || (sName && `${sName}.${key}` === name) || (sName && `${sName}.${local}` === name)) {
                drawing = d;
                actualName = key;
                break;
            }
        }
    }
    if (!drawing) {
        return undefined;
    }
    const sName = requireStructureName(state.drawingStructures.get(actualName), actualName);
    const localName = sName && actualName.startsWith(`${sName}.`) ? actualName.slice(sName.length + 1) : actualName;
    return {
        name: actualName,
        drawing,
        structureName: sName,
        localName,
        parentName: state.meta.get(actualName)?.parentName,
        proved: !!state.proved.get(actualName)
    };
}

export function getAllDrawings(state: DrawingStoreState): DrawingStoreEntry[] {
    return Array.from(state.drawings.keys()).map(name => entryFor(state, name));
}

export function getAllNames(state: DrawingStoreState): string[] {
    return Array.from(state.drawings.keys());
}

export function addDrawing(
    state: DrawingStoreState,
    name: string,
    drawing: Drawing,
    structureName: string
): Drawing {
    if (!name || !name.trim()) {
        throw new Error("Consistency Check Failed: Drawing name cannot be empty.");
    }
    const trimmedName = name.trim();
    if (state.drawings.has(trimmedName)) {
        throw new Error(`Consistency Check Failed: A drawing named '${trimmedName}' already exists.`);
    }
    if (drawing.isRule) {
        const ruleCheck = drawing.checkRuleConditions();
        if (!ruleCheck.isRule) {
            throw new Error(`Consistency Check Failed: Drawing '${trimmedName}' is marked as a rule but does not satisfy rule conditions: ${ruleCheck.reason}`);
        }
    }
    const trimmedStructure = requireStructureName(structureName, trimmedName);
    state.drawings.set(trimmedName, drawing);
    state.drawingStructures.set(trimmedName, trimmedStructure);
    return drawing;
}
