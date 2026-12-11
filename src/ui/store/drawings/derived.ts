import { SvelteSet } from 'svelte/reactivity';
import {
    generateFirstOrderReverseRules,
    type DrawingStoreEntry
} from '../../../index.svelte.ts';
import {
    ui,
    drawingStore,
    getDrawing,
    activeRecorder,
    pushToast
} from '../state.svelte.ts';

// ---------------------------------------------------------------------------
// Derived collections (reactively recomputed by callers from the signals they
// read: drawing artefacts/layers, the drawing store, and the recorder).
// ---------------------------------------------------------------------------
export interface StoreDrawing extends DrawingStoreEntry {
    isRule: boolean;
    isFirstOrder: boolean;
    isReversible: boolean;
    isAxiom: boolean;
    isAdditionalAssumption: boolean;
}

export function allDrawings(): StoreDrawing[] {
    return drawingStore.getAllDrawings().map(entry => ({
        ...entry,
        isRule: entry.drawing.isRule,
        isFirstOrder: drawingStore.checkIsFirstOrder(entry.drawing),
        isReversible: entry.drawing.isReversible,
        isAxiom: entry.drawing.isAxiom,
        isAdditionalAssumption: drawingStore.isAdditionalAssumption(entry.name)
    }));
}

export type RuleTag = { kind: 'invalid'; reason: string } | { kind: 'first' } | { kind: 'second' };

export function ruleTag(): RuleTag | null {
    if (!getDrawing().isRule) return null;
    const check = getDrawing().checkRuleConditions();
    if (!check.isRule) {
        return { kind: 'invalid', reason: check.reason ?? 'Unknown reason' } satisfies RuleTag;
    }
    return drawingStore.checkIsFirstOrder(getDrawing())
        ? ({ kind: 'first' } satisfies RuleTag)
        : ({ kind: 'second' } satisfies RuleTag);
}

export function unmarkInvalidRules(): void {
    for (const entry of drawingStore.getAllDrawings()) {
        const target = entry.drawing;
        if (!target.isRule) continue;
        const check = target.checkRuleConditions();
        if (!check.isRule) {
            // setIsRule(false) also clears isReversible: a rule and its
            // reverse rules cannot outlive the rule marking itself.
            target.setIsRule(false);
            pushToast('info', `Drawing '${entry.name}' is no longer a valid rule and has been unmarked: ${check.reason ?? 'unknown reason'}`);
            continue;
        }
        if (target.isReversible) {
            try {
                generateFirstOrderReverseRules(target);
            } catch (err) {
                target.setIsReversible(false);
                pushToast('info', `Drawing '${entry.name}' can no longer generate reverse rules and is no longer reversible: ${(err as Error).message}`);
            }
        }
    }
}

export function getSelectedDrawingNames(): string[] {
    // Keep the store order so reordering drawings in the panel is also the
    // order used when saving/exporting them.
    return drawingStore.getAllNames().filter(name => ui.exportSelection.has(name));
}

export interface RecordedStatementInfo {
    drawingName: string;
    lemmaName: string;
    proved: boolean;
    isMain: boolean;
}

export function recordedStatements(): RecordedStatementInfo[] {
    return activeRecorder().getRecordedStatements();
}

export function recordedStatementByDrawing(): Map<string, RecordedStatementInfo> {
    const map = new Map<string, RecordedStatementInfo>();
    for (const s of activeRecorder().getRecordedStatements()) {
        map.set(s.drawingName, s);
    }
    return map;
}

export function pendingProofCount(): number {
    return activeRecorder().getRecordedStatements().filter(s => !s.isMain && !s.proved).length;
}

export function toggleExportSelection(name: string): void {
    if (ui.exportSelection.has(name)) {
        ui.exportSelection.delete(name);
    } else {
        ui.exportSelection.add(name);
    }
}

export function setExportSelectionAll(checked: boolean): void {
    ui.exportSelection = checked ? new SvelteSet(drawingStore.getAllNames()) : new SvelteSet();
}
