import { drawingStore, pushToast } from '../state.svelte.ts';
import { clearProofUndoHistory } from '../proofUndo.svelte.ts';

export function markDrawingAsRule(name: string, isRule: boolean): void {
    try {
        clearProofUndoHistory();
        drawingStore.markAsRule(name, isRule);

    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function markDrawingAsAxiom(name: string, isAxiom: boolean): void {
    try {
        clearProofUndoHistory();
        drawingStore.markAsAxiom(name, isAxiom);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function toggleDrawingAxiom(name: string): void {
    const entry = drawingStore.getDrawing(name);
    if (!entry) return;
    markDrawingAsAxiom(name, !entry.drawing.isAxiom);
}

export function toggleAdditionalAssumption(name: string): void {
    try {
        drawingStore.toggleAdditionalAssumption(name);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function setDrawingReversible(savedRuleName: string, isReversible: boolean): void {
    const entry = drawingStore.getDrawing(savedRuleName);
    if (!entry) {
        pushToast('error', `Drawing '${savedRuleName}' does not exist.`);
        return;
    }
    try {
        entry.drawing.setIsReversible(isReversible);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}
