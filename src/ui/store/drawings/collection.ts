import { SvelteSet } from 'svelte/reactivity';
import { Drawing, DrawingStore } from '../../../index.svelte.ts';
import {
    ui,
    sortStore,
    drawingStore,
    getDrawing,
    setDrawing,
    discardActiveRecordings,
    pushToast
} from '../state.svelte.ts';
import { clearProofUndoHistory } from '../proofUndo.svelte.ts';
import { resetInteractionState } from '../editing';

export function canMoveDrawingUp(name: string): boolean {
    return drawingStore.canMoveDrawing(name, -1);
}

export function canMoveDrawingDown(name: string): boolean {
    return drawingStore.canMoveDrawing(name, 1);
}

export function moveDrawingUp(name: string): void {
    try {
        clearProofUndoHistory();
        drawingStore.moveDrawing(name, -1);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function moveDrawingDown(name: string): void {
    try {
        clearProofUndoHistory();
        drawingStore.moveDrawing(name, 1);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function duplicateDrawing(name: string): void {
    const source = drawingStore.getDrawing(name);
    if (!source) {
        pushToast('error', `Drawing '${name}' does not exist.`);
        return;
    }
    const input = prompt('Enter a name for the duplicate drawing:', `${name} copy`);
    if (!input || !input.trim()) return;
    const newName = input.trim();
    if (drawingStore.getDrawing(newName)) {
        pushToast('error', `A drawing named '${newName}' already exists.`);
        return;
    }
    try {
        clearProofUndoHistory();
        const copy = DrawingStore.cloneDrawing(source.drawing, sortStore);
        source.drawing.forgetSvgRefs();
        drawingStore.addDrawing(newName, copy, source.structureName);
        setDrawing(copy);
        ui.activeDrawingName = newName;
        resetInteractionState();
        pushToast('info', `Duplicated drawing as '${newName}'.`);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function newDrawing(): void {
    const structureName = ui.selectedStructure;
    if (!structureName || !drawingStore.getStructure(structureName)) {
        pushToast('error', 'Select a structure before creating a drawing.');
        return;
    }
    const input = prompt('Enter a name for the new drawing:');
    if (!input || !input.trim()) return;
    const name = input.trim();
    if (drawingStore.getDrawing(name)) {
        pushToast('error', `A drawing named '${name}' already exists.`);
        return;
    }
    const fresh = new Drawing(sortStore);
    try {
        clearProofUndoHistory();
        drawingStore.addDrawing(name, fresh, structureName);
        getDrawing().forgetSvgRefs();
        setDrawing(fresh);
        ui.activeDrawingName = name;
        resetInteractionState();
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

/**
 * Remove every drawing, sort, and algebraic structure, leaving a blank
 * workspace. An in-progress recording is abandoned rather than attached.
 */
export function clearWorkspace(): void {
    if (!confirm('Clear the whole workspace? This removes every drawing, sort, and algebraic structure. This cannot be undone.')) {
        return;
    }
    try {
        clearProofUndoHistory();
        discardActiveRecordings();
        ui.recordingActive = false;
        getDrawing().forgetSvgRefs();
        drawingStore.clear();
        sortStore.clear();
        setDrawing(new Drawing(sortStore));
        ui.activeDrawingName = null;
        ui.exportSelection = new SvelteSet();
        ui.selectedStructure = null;
        ui.hrxImport = null;
        ui.codeExport = null;
        ui.proofEditorName = null;
        ui.proofEditorRocqDraft = null;
        ui.expandedRuleGroups.clear();
        resetInteractionState();
        pushToast('info', 'Workspace cleared. Load an HRX archive to start again.');
    } catch (err) {
        pushToast('error', `Error clearing workspace:\n${(err as Error).message}`);
    }
}

export function deleteSelectedDrawings(names: string[]): void {
    if (names.length === 0) {
        pushToast('error', 'Select at least one drawing to delete.');
        return;
    }
    if (!confirm(`Are you sure you want to delete ${names.length} drawing(s): ${names.map(n => `'${n}'`).join(', ')}?`)) {
        return;
    }
    clearProofUndoHistory();
    const deleted = new Set(names);
    for (const name of names) {
        if (name === ui.activeDrawingName) {
            getDrawing().forgetSvgRefs();
            setDrawing(new Drawing(sortStore));
            ui.activeDrawingName = null;
            resetInteractionState();
        }
        drawingStore.deleteDrawing(name);
    }
    for (const name of deleted) {
        ui.exportSelection.delete(name);
    }
}

export function renameDrawingName(oldName: string, newName: string): void {
    try {
        clearProofUndoHistory();
        drawingStore.renameDrawing(oldName, newName);
        if (oldName === ui.activeDrawingName) {
            ui.activeDrawingName = newName;
        }
        if (ui.exportSelection.has(oldName)) {
            ui.exportSelection.delete(oldName);
            ui.exportSelection.add(newName);
        }

    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}
