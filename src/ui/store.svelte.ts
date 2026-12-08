import { untrack } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import {
    sortStore,
    getDrawing,
    setDrawing,
    drawingStore,
    rocqRecorder,
    exportTargetLabel,
    activeRecorder,
    runRecorderStep,
    ui,
    applyPersistedPanelWidths,
    persistPanelWidths,
    dismissToast,
    pushToast,
    allArtefacts,
    allLayers,
    stopPositionPicker,
    startPositionPicker,
    type ExportTarget,
    type CodeExport,
    type HrxImportSession,
    type DraftDependantsOption,
    type DraftArtefact,
    type PositionPicker,
    type ToastKind,
    type Toast
} from './store/state.svelte.ts';
import {
    clearProofUndoHistory,
    withProofUndo,
    canUndoProofStep,
    undoProofStep
} from './store/proofUndo.svelte.ts';
import {
    applyPickedPosition,
    getSinglePositionAttr,
    isPositionPickerActive,
    isDraftPickerActive,
    togglePositionPicker,
    toggleDraftPicker,
    findNextUnfilledDependency,
    setDraftDataField,
    setDraftLayer,
    startDraftForSort,
    startDuplicateArtefact,
    duplicateArtefactNode,
    cancelDraft,
    selectedDuplicateDependants,
    setDuplicateDependantSelected,
    includeTransitiveDuplicateDependants,
    createDraftArtefact,
    finalizeDraftIfComplete,
    isDraftComplete,
    startMergeMode,
    cancelMergeMode,
    selectMergeArtefact,
    isRecordedMerge,
    canMergeArtefacts,
    performMerge,
    equalityMergeValidation,
    startEqualityMerge,
    cancelEqualityMerge,
    toggleEqualityMergeChild,
    setEqualityMergeSurvivor,
    performEqualityMerge,
    mergeBaseOpacityFor,
    isDuplicateEligible,
    isProvablyEqualCandidate,
    getArtefactLabel,
    equalityChildren,
    sortFilterMatches,
    isSortConstructible,
    resetInteractionState,
    selectArtefactToInspect,
    setArtefactDataField,
    setInspectedLabel,
    setArtefactLayer,
    pickDraftDependency,
    toggleEqualityExtend,
    pickEqualityDependency,
    removeArtefactNode,
    canMoveArtefactUp,
    canMoveArtefactDown,
    moveArtefactUp,
    moveArtefactDown,
    onArtefactNodeClick,
    addRootLayer,
    addChildLayer,
    renameLayer,
    deleteLayer,
    duplicateLayer,
    toggleLayerVisibility,
    toggleArtefactVisibility,
    setArtefactsVisibility,
    toggleLayerFocus,
    setLayerColor,
    toggleLayerColorEnabled,
    isRuleFilterableArtefact,
    selectedRuleFilterArtefacts,
    toggleRuleFilterPicking,
    toggleRuleFilterArtefact,
    removeRuleFilterArtefact,
    clearRuleFilterArtefacts,
    type EqualityMergeValidation
} from './store/editing';

export {
    sortStore,
    getDrawing,
    drawingStore,
    rocqRecorder,
    exportTargetLabel,
    activeRecorder,
    runRecorderStep,
    ui,
    applyPersistedPanelWidths,
    persistPanelWidths,
    dismissToast,
    pushToast,
    allArtefacts,
    allLayers,
    stopPositionPicker,
    startPositionPicker,
    clearProofUndoHistory,
    canUndoProofStep,
    undoProofStep,
    applyPickedPosition,
    getSinglePositionAttr,
    isPositionPickerActive,
    isDraftPickerActive,
    togglePositionPicker,
    toggleDraftPicker,
    findNextUnfilledDependency,
    setDraftDataField,
    setDraftLayer,
    startDraftForSort,
    startDuplicateArtefact,
    duplicateArtefactNode,
    cancelDraft,
    selectedDuplicateDependants,
    setDuplicateDependantSelected,
    includeTransitiveDuplicateDependants,
    createDraftArtefact,
    finalizeDraftIfComplete,
    isDraftComplete,
    startMergeMode,
    cancelMergeMode,
    selectMergeArtefact,
    isRecordedMerge,
    canMergeArtefacts,
    performMerge,
    equalityMergeValidation,
    startEqualityMerge,
    cancelEqualityMerge,
    toggleEqualityMergeChild,
    setEqualityMergeSurvivor,
    performEqualityMerge,
    mergeBaseOpacityFor,
    isDuplicateEligible,
    isProvablyEqualCandidate,
    getArtefactLabel,
    equalityChildren,
    sortFilterMatches,
    isSortConstructible,
    resetInteractionState,
    selectArtefactToInspect,
    setArtefactDataField,
    setInspectedLabel,
    setArtefactLayer,
    pickDraftDependency,
    toggleEqualityExtend,
    pickEqualityDependency,
    removeArtefactNode,
    canMoveArtefactUp,
    canMoveArtefactDown,
    moveArtefactUp,
    moveArtefactDown,
    onArtefactNodeClick,
    addRootLayer,
    addChildLayer,
    renameLayer,
    deleteLayer,
    duplicateLayer,
    toggleLayerVisibility,
    toggleArtefactVisibility,
    setArtefactsVisibility,
    toggleLayerFocus,
    setLayerColor,
    toggleLayerColorEnabled,
    isRuleFilterableArtefact,
    selectedRuleFilterArtefacts,
    toggleRuleFilterPicking,
    toggleRuleFilterArtefact,
    removeRuleFilterArtefact,
    clearRuleFilterArtefacts
};
export type {
    ExportTarget,
    CodeExport,
    HrxImportSession,
    DraftDependantsOption,
    DraftArtefact,
    PositionPicker,
    ToastKind,
    Toast,
    EqualityMergeValidation
};
import {
    SortStore,
    Drawing,
    DrawingStore,
    Artefact,
    findFirstOrderRuleApplications,
    findSecondOrderRuleApplications,
    applyFirstOrderRule,
    applySecondOrderRule,
    generateFirstOrderReverseRules,
    reverseRuleEntryName,
    reversiblePremiseLayerNames,
    filterRedundantRuleApplications,
    filterNoProgressRuleApplications,
    filterSolvesGoalRuleApplications,
    getFirstOrderStatementChildLayer,
    isEqualityRule,
    computeProved,
    type DrawingStoreEntry,
    type RuleInstanceRef,
    type RuleApplication,
    type MatchOptions,
    type DerivedRule
} from '../index.svelte.ts';
import {
    analyseHrxArchive,
    applyHrxImportPlan,
    validateHrxPlan
} from '../hrx/load';
import { exportHrx } from '../hrx/export';
import {
    exportDrawingsToRocq,
    drawingExportNames,
    ruleTypeInfo,
    newExportRegistry
} from '../rocq_export';
import type { ProofTrace } from '../proof_trace';

// ---------------------------------------------------------------------------
// Derived collections (reactively recomputed by callers from the signals they
// read: drawing artefacts/layers, the drawing store, and the recorder).
// ---------------------------------------------------------------------------
export interface StoreDrawing extends DrawingStoreEntry {
    isRule: boolean;
    isFirstOrder: boolean;
    isReversible: boolean;
}

export function allDrawings(): StoreDrawing[] {
    return drawingStore.getAllDrawings().map(entry => ({
        ...entry,
        isRule: entry.drawing.isRule,
        isFirstOrder: drawingStore.checkIsFirstOrder(entry.drawing),
        isReversible: entry.drawing.isReversible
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

// ---------------------------------------------------------------------------
// Algebraic structures
// ---------------------------------------------------------------------------

export function structureNames(): string[] {
    return drawingStore.getStructures().map(structure => structure.name);
}

export function setSelectedStructure(name: string | null): void {
    ui.selectedStructure = name && drawingStore.getStructure(name) ? name : null;
}

/** Available rules for the selected structure, or null when unrestricted. */
export function selectedStructureRuleNames(): Set<string> | null {
    const name = ui.selectedStructure;
    if (!name || !drawingStore.getStructure(name)) return null;
    return drawingStore.getStructureRuleNames(name, sortStore);
}

/** Rule instances available for the selected structure, or null when unrestricted. */
export function selectedStructureRuleInstances(): Map<string, RuleInstanceRef> | null {
    const name = ui.selectedStructure;
    if (!name || !drawingStore.getStructure(name)) return null;
    return drawingStore.getStructureRuleInstances(name, sortStore);
}

/** Sorts shown for the selected structure, or null when unrestricted. */
export function selectedStructureSortNames(): Set<string> | null {
    const name = ui.selectedStructure;
    if (!name || !drawingStore.getStructure(name)) return null;
    return drawingStore.getStructureSortNames(name, sortStore);
}

export function setActiveDrawing(name: string): boolean {
    try {
        const entry = drawingStore.getDrawing(name);
        if (!entry) {
            pushToast('error', `Drawing '${name}' does not exist.`);
            return false;
        }
        getDrawing().forgetSvgRefs();
        setDrawing(entry.drawing);
        ui.activeDrawingName = name;
        ui.expandedRuleGroups.clear();
        resetInteractionState();
        syncProvedStatus();
        return true;
    } catch (err) {
        pushToast('error', `Error opening drawing:\n${(err as Error).message}`);
        return false;
    }
}

export function getSelectedDrawingNames(): string[] {
    // Keep the store order so reordering drawings in the panel is also the
    // order used when saving/exporting them.
    return drawingStore.getAllNames().filter(name => ui.exportSelection.has(name));
}

export function downloadDrawingsJson(names: string[]): void {
    try {
        const jsonStr = drawingStore.exportDrawingsJSON(names);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'drawings.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (err) {
        pushToast('error', `Error exporting drawings:\n${(err as Error).message}`);
    }
}

export function openCodeExport(names: string[]): void {
    try {
        const drawings: DrawingStoreEntry[] = names
            .map(name => drawingStore.getDrawing(name))
            .filter((d): d is DrawingStoreEntry => !!d);
        if (drawings.length === 0) {
            pushToast('error', 'Error exporting drawings:\nNo drawings found in the store.');
            return;
        }
        const rocq = exportDrawingsToRocq(drawings, sortStore, drawingStore);
        const ruleCount = drawings.filter(d => d.drawing.isRule).length;
        ui.codeExport = { names, ruleCount, rocq };
    } catch (err) {
        pushToast('error', `Error exporting drawings:\n${(err as Error).message}`);
    }
}

export function closeCodeExport(): void {
    ui.codeExport = null;
}

export async function copyCodeToClipboard(code: string, target: ExportTarget, ruleCount: number): Promise<void> {
    try {
        await navigator.clipboard.writeText(code);
        pushToast('info', `Exported ${ruleCount} rule${ruleCount === 1 ? '' : 's'} to ${exportTargetLabel(target)}.`);
    } catch {
        pushToast('error', 'Error exporting drawings:\nClipboard access failed.');
    }
}

export function uniqueProofDrawingName(baseName: string): string {
    let candidate = `${baseName} (proof)`;
    let n = 2;
    while (drawingStore.getDrawing(candidate)) {
        candidate = `${baseName} (proof) (${n})`;
        n++;
    }
    return candidate;
}

// The recorder emits a trailing `Qed.` only when the main goal and every inline
// subgoal are closed; a partial proof ends with `Admitted.` instead.
export function isCompleteProofScript(script: string | null): boolean {
    return script?.trimEnd().endsWith('Qed.') ?? false;
}

export function splitFirstOrderRecording(
    name: string,
    snapshot: Drawing,
    rocqScript: string | null,
    proofTrace: ProofTrace | null = null
): { proofName: string } {
    if (getFirstOrderStatementChildLayer(snapshot) === null) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' is not a first-order statement; the recording cannot be attached as a rule proof.`);
    }
    const entry = drawingStore.getDrawing(name);
    if (!entry) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist; the recording cannot be attached as a rule proof.`);
    }
    const parent = entry.parentName;
    const proofName = uniqueProofDrawingName(name);
    if (rocqScript) {
        snapshot.setRocqProof(rocqScript);
    }
    if (proofTrace) {
        snapshot.setProofTrace(proofTrace);
    }
    snapshot.setIsRule(true);
    drawingStore.renameDrawing(name, proofName);
    if (ui.activeDrawingName === name) {
        ui.activeDrawingName = proofName;
    }
    if (ui.exportSelection.has(name)) {
        ui.exportSelection.delete(name);
        ui.exportSelection.add(proofName);
    }
    drawingStore.addDrawing(name, snapshot);
    if (parent) {
        drawingStore.setDrawingParent(name, parent);
    }
    return { proofName };
}

export function openProofEditor(name: string, drafts?: { rocq?: string }): void {
    ui.proofEditorName = name;
    ui.proofEditorRocqDraft = drafts?.rocq ?? null;
}

export function closeProofEditor(): void {
    ui.proofEditorName = null;
    ui.proofEditorRocqDraft = null;
}

function setDrawingProof(name: string, target: ExportTarget, script: string): void {
    const entry = drawingStore.getDrawing(name);
    if (!entry) {
        pushToast('error', `Drawing '${name}' does not exist.`);
        return;
    }
    const trimmed = script.trim();
    switch (target) {
        case 'rocq':
            entry.drawing.setRocqProof(trimmed ? script : null);
            break;
    }
    pushToast('info', trimmed ? `Proof of '${name}' updated.` : `Proof removed from '${name}'.`);
}

export function updateDrawingProof(name: string, target: ExportTarget, script: string): void {
    try {
        setDrawingProof(name, target, script);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function removeDrawingProofs(name: string): void {
    try {
        const entry = drawingStore.getDrawing(name);
        if (!entry) {
            pushToast('error', `Drawing '${name}' does not exist.`);
            return;
        }
        entry.drawing.setRocqProof(null);
        pushToast('info', `Proofs removed from '${name}'.`);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function buildAdmittedProof(drawing: Drawing, name: string, sortStore: SortStore, target: ExportTarget): string {
    const exportNames = drawingExportNames(drawing, name, sortStore);
    const info = ruleTypeInfo(drawing, name, sortStore, newExportRegistry(sortStore), { reserveParam: false, includePremises: false });
    switch (target) {
        case 'rocq':
            return `Lemma ${exportNames.moduleName}_rule : ${info.type}.\nProof.\n  admit.\nAdmitted.`;
    }
}

export function suggestAdmittedProof(name: string): void {
    try {
        const entry = drawingStore.getDrawing(name);
        if (!entry) {
            pushToast('error', `Drawing '${name}' does not exist.`);
            return;
        }
        const rocq = buildAdmittedProof(entry.drawing, name, sortStore, 'rocq');
        openProofEditor(name, { rocq });
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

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

// ---------------------------------------------------------------------------
// Drawing store / rule / recording app actions
// ---------------------------------------------------------------------------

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
        drawingStore.addDrawing(newName, copy);
        setDrawing(copy);
        ui.activeDrawingName = newName;
        resetInteractionState();
        pushToast('info', `Duplicated drawing as '${newName}'.`);
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function newDrawing(): void {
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
        drawingStore.addDrawing(name, fresh);
        getDrawing().forgetSvgRefs();
        setDrawing(fresh);
        ui.activeDrawingName = name;
        resetInteractionState();
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export async function importDrawingsFile(file: File): Promise<void> {
    if (file.name.toLowerCase().endsWith('.hrx')) {
        await importHrxFile(file);
        return;
    }

    const text = await file.text();
    try {
        const { names, renames } = drawingStore.importDrawingsJSON(text, sortStore);
        let summary = `Imported ${names.length} drawing(s): ${names.map(n => `'${n}'`).join(', ')}.`;
        if (renames.length > 0) {
            summary += `\nRenamed on collision: ${renames.map(r => `'${r.requested}' -> '${r.actual}'`).join(', ')}.`;
        }
        pushToast('info', summary);

    } catch (err) {
        pushToast('error', `Error importing drawing:\n${(err as Error).message}`);
    }
}

export async function importHrxFile(file: File): Promise<void> {
    const text = await file.text();
    try {
        const plan = analyseHrxArchive(text, sortStore, drawingStore, { ui: true });
        ui.hrxImport = { fileName: file.name, text, plan };
    } catch (err) {
        pushToast('error', `Error importing HRX archive:\n${(err as Error).message}`);
    }
}

export function cancelHrxImport(): void {
    ui.hrxImport = null;
}

export function applyHrxImport(): void {
    const session = ui.hrxImport;
    if (!session) return;
    if (validateHrxPlan(session.plan, sortStore, drawingStore).hasErrors) return;

    try {
        clearProofUndoHistory();
        const { plan } = session;
        const result = applyHrxImportPlan(session.text, plan, sortStore, drawingStore);

        const parts: string[] = [];
        if (result.sortsAdded.length > 0) {
            parts.push(`added sorts: ${result.sortsAdded.join(', ')}`);
        }
        const replacedDrawFunctions = plan.sorts.filter(row => row.kind === 'existing' && row.replaceDrawFunctions);
        if (replacedDrawFunctions.length > 0) {
            parts.push(`replaced draw functions for sorts: ${replacedDrawFunctions.map(row => row.name).join(', ')}`);
        }
        const replacedEquations = plan.sorts.filter(row => row.kind === 'existing' && !row.keepEquations && row.weakerEquations);
        if (replacedEquations.length > 0) {
            parts.push(`replaced equations for sorts: ${replacedEquations.map(row => row.name).join(', ')}`);
        }
        if (result.sortsKeptWithExistingEquations.length > 0) {
            parts.push(`kept existing equations for sorts: ${result.sortsKeptWithExistingEquations.join(', ')}`);
        }
        if (result.modulesAdded.length > 0) {
            parts.push(`added modules: ${result.modulesAdded.join(', ')}`);
        }
        if (result.structuresAdded.length > 0) {
            parts.push(`added structures: ${result.structuresAdded.join(', ')}`);
        }
        if (result.structuresReplaced.length > 0) {
            parts.push(`replaced structures: ${result.structuresReplaced.join(', ')}`);
        }
        for (const drawing of result.drawings) {
            if (drawing.action === 'kept') continue;
            if (drawing.action === 'replaced') {
                parts.push(`replaced '${drawing.name}' with imported data`);
            } else if (drawing.action === 'renamed') {
                parts.push(`renamed '${drawing.requestedName}' -> '${drawing.name}'`);
            } else {
                parts.push(`added '${drawing.name}'`);
            }
        }
        if (result.drawings.some(d => d.action === 'replaced' && d.name === ui.activeDrawingName)) {
            setActiveDrawing(ui.activeDrawingName!);
        }
        pushToast('info', `Imported HRX archive.\n${parts.join('\n')}`);
        ui.hrxImport = null;
    } catch (err) {
        pushToast('error', `Error importing HRX archive:\n${(err as Error).message}`);
    }
}

export function downloadHrxFile(names: string[]): void {
    try {
        const hrx = exportHrx(names, sortStore, drawingStore);
        const blob = new Blob([hrx], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'drawings.hrx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (err) {
        pushToast('error', `Error exporting HRX archive:\n${(err as Error).message}`);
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

export function markDrawingAsRule(name: string, isRule: boolean): void {
    try {
        clearProofUndoHistory();
        drawingStore.markAsRule(name, isRule);

    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function toggleProofRecording(): void {
    try {
        // Starting or stopping a recording replaces the snapshots undo relies
        // on, so no checkpoint may survive the transition.
        clearProofUndoHistory();
        const recorder = activeRecorder();
        if (recorder.isActive()) {
            const mainName = recorder.getRecordedDrawingName();
            const snapshot = recorder.takeSnapshot();
            const usedRuleNames = recorder.getUsedRuleNames();
            const { script: rocqScript, trace: proofTrace } = rocqRecorder.isActive()
                ? rocqRecorder.stopWithProofTrace()
                : { script: null, trace: null };
            ui.recordingActive = false;

            const entry = mainName ? drawingStore.getDrawing(mainName) : undefined;
            // The recording is tied to the drawing's first-order shape, which can
            // have changed mid-recording (a layer added or removed); the live
            // drawing, not the start-of-recording snapshot, decides this.
            const splittable = !!entry && snapshot !== null && getFirstOrderStatementChildLayer(entry.drawing) !== null;
            if (!splittable) {
                // Recording only starts on a first-order statement, so reaching
                // here means the drawing stopped being one mid-recording. The
                // recording is discarded rather than offered anywhere.
                pushToast('error', 'Proof Recording Error:\nThe recorded drawing is no longer a first-order statement; the recording was discarded.');
                return;
            }

            try {
                const { proofName } = splitFirstOrderRecording(mainName!, snapshot!, rocqScript, proofTrace);
                const proofCompleted = isCompleteProofScript(rocqScript);
                if (proofCompleted) {
                    // Delete the working tree only after moving the canvas to the
                    // rule drawing that now owns the attached proof. Deleting the
                    // root also removes every derived subgoal drawing beneath it.
                    setActiveDrawing(mainName!);
                    drawingStore.deleteDrawing(proofName);
                    ui.exportSelection.delete(proofName);
                }
                pushToast('info', proofCompleted
                    ? `Proof recording saved: '${mainName}' now carries its completed proof; the proof drawing and its subgoals were removed.`
                    : `Proof recording saved: '${mainName}' is now a rule carrying its proof; the proof-working drawing is '${proofName}'.`);
                // Open the proof export window with the recorded proof checked
                // together with every rule it used, so the exported code is
                // self-contained. Used rules come first: the recorded proof
                // references their parameters, which Rocq requires to be declared
                // before use.
                const exportNames: string[] = [];
                for (const name of usedRuleNames) {
                    if (name !== mainName && !exportNames.includes(name) && drawingStore.getDrawing(name)) {
                        exportNames.push(name);
                    }
                }
                exportNames.push(mainName!);
                ui.exportSelection = new SvelteSet(exportNames);
                openCodeExport(exportNames);
            } catch (err) {
                pushToast('error', `Proof Recording Error:\n${(err as Error).message}`);
            }
        } else {
            if (getFirstOrderStatementChildLayer(getDrawing()) === null) {
                pushToast('error', 'Cannot start proof recording: the drawing is not a first-order statement (expected exactly one root layer and one child layer).');
                return;
            }
            const name = ui.activeDrawingName ?? 'Unsaved Drawing';
            rocqRecorder.start(getDrawing(), name, sortStore);
            ui.recordingActive = true;
            // Open the Applicable Rules panel so the rules available for the
            // proof are visible right away.
            ui.rulesPanelCollapsed = false;
        }

    } catch (err) {
        pushToast('error', `Proof Recording Error:\n${(err as Error).message}`);
    }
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

export function syncProvedStatus(): void {
    try {
        const solvedDrawing = getDrawing();
        const child = getFirstOrderStatementChildLayer(getDrawing());
        let proved = false;
        if (child) {
            const result = getDrawing().checkLayerProvable(child.id);
            proved = result.provable;
            if (proved) {
                const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
                recordProve(child.id, result.match ?? null, activeName);
            }
        }
        // Recording may have loaded another subgoal, which synced its own status
        // on load. The flag belongs to the drawing we just examined, so stop once
        // the active drawing is no longer that one.
        if (getDrawing() !== solvedDrawing) {
            return;
        }
        const name = ui.activeDrawingName;
        if (name) {
            drawingStore.setDrawingProved(name, proved);
        }
    } catch (err) {
        pushToast('error', `Proved status check failed:\n${(err as Error).message}`);
    }
}

// Re-entrancy guard for the solve -> load-next-subgoal walk below. Loading a
// subgoal runs syncProvedStatus, which can close that subgoal's proof and
// re-enter here; the walk below owns the chain instead.
let advancingSubgoals = false;

// A goal of the recorded drawing tree was just solved. The next subgoal still
// awaiting a proof is loaded straight away; once none are left the recording is
// terminated, which attaches the script to the drawing and opens the proof
// modal.
function advanceAfterSolve(solvedName: string): void {
    advancingSubgoals = true;
    try {
        for (;;) {
            const recorder = activeRecorder();
            const next = recorder.nextPendingSubgoal();
            if (!next) {
                pushToast('info', `'${solvedName}' is solved and no subgoal is pending: stopping proof recording.`);
                toggleProofRecording();
                return;
            }
            if (!setActiveDrawing(next.drawingName)) {
                return;
            }
            pushToast('info', `'${solvedName}' is solved. Loaded the next subgoal: '${next.drawingName}'.`);
            solvedName = next.drawingName;
            // setActiveDrawing syncs the proved status, so a subgoal that is
            // already provable is discharged on load; keep walking in that case
            // so the chain cannot dead-end on an already-solved subgoal.
            if (recorder.statementInfo(next.drawingName)?.proved !== true) {
                return;
            }
        }
    } finally {
        advancingSubgoals = false;
    }
}

// Records a successful proof of `layerId` and reacts to it when this call is the
// one that closed the proof. Re-proving an already-solved goal records nothing
// and advances nothing, so the subgoal queue is never skipped.
function recordProve(layerId: string, match: Map<Artefact, Artefact> | null, hostActiveName: string): void {
    let closed = false;
    runRecorderStep(recorder => {
        closed = recorder.recordProveSuccess(getDrawing(), layerId, match, hostActiveName) || closed;
    });
    if (!closed || advancingSubgoals) {
        return;
    }
    const recorder = activeRecorder();
    if (!ui.recordingActive || !recorder.isActive()) {
        return;
    }
    // Only goals that belong to this recording navigate; proving an unrelated
    // drawing is a no-op.
    if (!recorder.statementInfo(hostActiveName)) {
        return;
    }
    advanceAfterSolve(hostActiveName);
}

export function toggleFilterRedundantMatches(): void {
    ui.filterRedundantMatches = !ui.filterRedundantMatches;
}

export function toggleFilterNoProgressMatches(): void {
    ui.filterNoProgressMatches = !ui.filterNoProgressMatches;
}

export function toggleFilterInjectiveMatches(): void {
    ui.filterInjectiveMatches = !ui.filterInjectiveMatches;
}

export function toggleFilterFlexibleMatches(): void {
    ui.filterFlexibleMatches = !ui.filterFlexibleMatches;
}

export function toggleFilterSolvesGoalMatches(): void {
    ui.filterSolvesGoalMatches = !ui.filterSolvesGoalMatches;
}

export function toggleAutoApplyEqualityRules(): void {
    ui.autoApplyEqualityRules = !ui.autoApplyEqualityRules;
    if (ui.autoApplyEqualityRules) {
        runEqualityRuleAutoApply();
    }
}

export function solvesGoalFilterApplicable(): boolean {
    return getFirstOrderStatementChildLayer(getDrawing()) !== null;
}

// Rule-name filter semantics shared by the live name preview and the committed
// computation: empty selects nothing, '*' selects everything, and any other
// text is a case-insensitive substring of the rule name.
export function ruleNameMatches(name: string, query: string): boolean {
    const needle = query.trim().toLowerCase();
    if (needle === '') return false;
    if (needle === '*') return true;
    return name.toLowerCase().includes(needle);
}

// Cheap: reads rule names only, never runs the rule matcher.
export function matchingRuleNames(query: string): string[] {
    const instances = selectedStructureRuleInstances();
    if (instances) {
        const names: string[] = [];
        const seen = new Set<string>();
        const push = (name: string): void => {
            if (!seen.has(name)) {
                seen.add(name);
                names.push(name);
            }
        };
        for (const ref of instances.values()) {
            if (ruleNameMatches(ref.displayName, query) || ruleNameMatches(ref.name, query)) {
                push(ref.displayName);
            }
            const source = drawingStore.getDrawing(ref.sourceName)?.drawing;
            if (source?.isReversible) {
                for (const premiseName of reversiblePremiseLayerNames(source)) {
                    const virtualDisplayName = reverseRuleEntryName(ref.displayName, premiseName);
                    const virtualName = reverseRuleEntryName(ref.name, premiseName);
                    if (ruleNameMatches(virtualDisplayName, query) || ruleNameMatches(virtualName, query)) {
                        push(virtualDisplayName);
                    }
                }
            }
        }
        return names;
    }

    const names: string[] = [];
    for (const entry of drawingStore.getAllDrawings()) {
        if (!entry.drawing.isRule) continue;
        if (ruleNameMatches(entry.name, query)) {
            names.push(entry.name);
        }
        if (entry.drawing.isReversible) {
            for (const premiseName of reversiblePremiseLayerNames(entry.drawing)) {
                const virtualName = reverseRuleEntryName(entry.name, premiseName);
                if (ruleNameMatches(virtualName, query)) {
                    names.push(virtualName);
                }
            }
        }
    }
    return names;
}

export function commitRuleNameFilter(): void {
    ui.computedRuleNameFilter = ui.ruleNameFilter;
}

// ---------------------------------------------------------------------------
// Applicable rules (computed reactively by RuleApplications.svelte)
// ---------------------------------------------------------------------------

// Rules with more possible applications than this preview only one more match
// while collapsed, which is enough to know the full list cannot be shown yet.
// The threshold controls lazy matching only; every rule with several matches is
// collapsible.
export const RULE_APPLICATION_GROUP_THRESHOLD = 10;
export const RULE_APPLICATION_PREVIEW_LIMIT = RULE_APPLICATION_GROUP_THRESHOLD + 1;

export interface RuleAppEntry {
    /** Internal deterministic name used for matching and proof traces. */
    name: string;
    /** Name shown in the panel; the source rule name for a virtual copy. */
    displayName: string;
    /** Set when this entry is a remapped copy of a stored rule. */
    copyOf?: { source: string; remap: Record<string, string> };
    drawing: Drawing;
    isFirstOrder: boolean;
    isEqualityRule: boolean;
    applications: RuleApplication[];
    /** Raw number of applications found, before panel filters. */
    applicationCount: number;
    /** True when the search stopped at the preview limit. */
    truncated: boolean;
    hiddenRedundant: number;
    hiddenNoProgress: number;
    hiddenSolvesGoal: number;
    /**
     * Set when this entry applies the reverse rule generated on demand from a
     * premise of a reversible second-order rule, instead of a stored drawing.
     * `drawing` is then a freshly generated (not stored) first-order rule.
     */
    reverseOf?: { ruleName: string; premiseName: string };
}

export function setRuleGroupExpanded(name: string, expanded: boolean): void {
    if (expanded) {
        ui.expandedRuleGroups.add(name);
    } else {
        ui.expandedRuleGroups.delete(name);
    }
}

/**
 * Matching options default to the panel's 'Injective match' / 'Flexible match'
 * checkboxes. The auto-apply pass passes its own options instead (see
 * `AUTO_APPLY_MATCH_OPTIONS`).
 *
 * `limitForRule` lets the panel ask for only a preview of the applications of
 * a collapsed rule. Rules it returns `undefined` for are matched completely.
 *
 * `includeRule` restricts which rules are matched at all. It is checked before
 * the expensive matcher runs, and defaults to all rules; callers that do not
 * use the panel name filter (auto-apply, applying a single rule) leave it out.
 */
export function computeRuleMatches(
    matchOptions?: MatchOptions,
    limitForRule?: (name: string) => number | undefined,
    includeRule?: (name: string) => boolean
): RuleAppEntry[] {
    // Tracked structural guard: the matcher below runs under `untrack`, so this
    // derived still invalidates when the host drawing changes. We deliberately
    // read each artefact's reactive fields (membership, sort, layer, dependency
    // record) and the layer set so that any structural edit re-runs the search.
    const hostGuard = getDrawing().getArtefacts().map(a => {
        void a.sortName;
        void a.layerId;
        void a.dependencies;
        return a;
    });
    void hostGuard;
    void getDrawing().getAllLayers();

    const options: MatchOptions = matchOptions ?? {
        injective: ui.filterInjectiveMatches,
        flexible: ui.filterFlexibleMatches,
        mustInvolve: [...ui.ruleFilterArtefacts]
    };
    const instances = selectedStructureRuleInstances();
    const entries: RuleAppEntry[] = [];

    const matchEntry = (
        name: string,
        displayName: string,
        ruleDrawing: Drawing,
        isFirstOrder: boolean,
        reverseOf?: { ruleName: string; premiseName: string },
        copyOf?: { source: string; remap: Record<string, string> }
    ): void => {
        let applications: RuleApplication[];
        const requestedLimit = limitForRule?.(name);
        const maxApplications = requestedLimit !== undefined
            && Number.isFinite(requestedLimit)
            && requestedLimit > 0
            ? requestedLimit
            : undefined;
        try {
            applications = untrack(() => isFirstOrder
                ? findFirstOrderRuleApplications(ruleDrawing, getDrawing(), options, maxApplications)
                : findSecondOrderRuleApplications(ruleDrawing, getDrawing(), options, maxApplications));
        } catch {
            return;
        }

        entries.push({
            name,
            displayName,
            copyOf,
            drawing: ruleDrawing,
            isFirstOrder,
            isEqualityRule: isFirstOrder && isEqualityRule(ruleDrawing),
            applications,
            applicationCount: applications.length,
            truncated: maxApplications !== undefined && applications.length >= maxApplications,
            hiddenRedundant: 0,
            hiddenNoProgress: 0,
            hiddenSolvesGoal: 0,
            reverseOf
        });
    };

    // Reverse rules are generated on demand from a reversible second-order
    // rule's premises, matched and applied exactly like a stored first-order
    // rule, but never persisted as their own drawing.
    const matchReverseRules = (
        name: string,
        displayName: string,
        ruleDrawing: Drawing,
        copyOf?: { source: string; remap: Record<string, string> }
    ): void => {
        if (!ruleDrawing.isReversible) return;
        let reverseResults: ReturnType<typeof generateFirstOrderReverseRules>;
        try {
            reverseResults = generateFirstOrderReverseRules(ruleDrawing);
        } catch {
            return;
        }
        for (const result of reverseResults) {
            const virtualName = reverseRuleEntryName(name, result.premiseName);
            const virtualDisplayName = reverseRuleEntryName(displayName, result.premiseName);
            if (includeRule && !includeRule(virtualName) && !includeRule(virtualDisplayName)) continue;
            matchEntry(
                virtualName,
                virtualDisplayName,
                result.drawing,
                true,
                { ruleName: name, premiseName: result.premiseName },
                copyOf
            );
        }
    };

    if (instances) {
        for (const ref of instances.values()) {
            let ruleDrawing: Drawing | undefined;
            try {
                ruleDrawing = drawingStore.instantiateRule(ref, sortStore);
            } catch {
                continue;
            }
            if (!ruleDrawing?.isRule) continue;
            const copyOf = ref.remap
                ? { source: ref.sourceName, remap: { ...ref.remap } }
                : undefined;
            // A name filter may target the base rule or one of its virtual
            // reverse rules; `matchReverseRules` checks the reverse names.
            if (!includeRule || includeRule(ref.name) || includeRule(ref.displayName)) {
                matchEntry(
                    ref.name,
                    ref.displayName,
                    ruleDrawing,
                    drawingStore.checkIsFirstOrder(ruleDrawing),
                    undefined,
                    copyOf
                );
            }
            matchReverseRules(ref.name, ref.displayName, ruleDrawing, copyOf);
        }
        return entries;
    }

    for (const entry of drawingStore.getAllDrawings()) {
        const ruleDrawing = entry.drawing;
        if (!ruleDrawing.isRule) continue;
        const isFirstOrder = drawingStore.checkIsFirstOrder(ruleDrawing);

        if (!includeRule || includeRule(entry.name)) {
            matchEntry(entry.name, entry.name, ruleDrawing, isFirstOrder);
        }
        matchReverseRules(entry.name, entry.name, ruleDrawing);
    }
    return entries;
}

export function applyRuleFilters(entries: RuleAppEntry[]): RuleAppEntry[] {
    return entries.map(entry => {
        // A truncated preview is only used while the group is collapsed. Its
        // rows and hidden-match counts are not shown, and filtering a partial
        // list would produce misleading counts. Expanding the group recomputes
        // the full match list and filters it normally.
        if (entry.truncated) {
            return { ...entry, hiddenRedundant: 0, hiddenNoProgress: 0, hiddenSolvesGoal: 0 };
        }

        const { drawing: ruleDrawing } = entry;
        let applications = entry.applications;

        let hiddenRedundant = 0;
        if (ui.filterRedundantMatches && applications.length > 1) {
            const total = applications.length;
            applications = untrack(() => filterRedundantRuleApplications(ruleDrawing, getDrawing(), applications));
            hiddenRedundant = total - applications.length;
        }

        let hiddenNoProgress = 0;
        if (ui.filterNoProgressMatches && applications.length > 0) {
            const total = applications.length;
            applications = untrack(() => filterNoProgressRuleApplications(ruleDrawing, getDrawing(), applications));
            hiddenNoProgress = total - applications.length;
        }

        let hiddenSolvesGoal = 0;
        if (ui.filterSolvesGoalMatches && applications.length > 0) {
            const total = applications.length;
            applications = untrack(() => filterSolvesGoalRuleApplications(ruleDrawing, getDrawing(), applications));
            hiddenSolvesGoal = total - applications.length;
        }

        return { ...entry, applications, hiddenRedundant, hiddenNoProgress, hiddenSolvesGoal };
    });
}

export function computeRuleApplications(includeRule?: (name: string) => boolean): RuleAppEntry[] {
    return applyRuleFilters(computeRuleMatches(undefined, (name) =>
        ui.expandedRuleGroups.has(name) ? undefined : RULE_APPLICATION_PREVIEW_LIMIT,
        includeRule
    ));
}

// ---------------------------------------------------------------------------
// Auto-applying equality rules
// ---------------------------------------------------------------------------

// Re-entrancy guard: the pass below drives the application code, which triggers
// the pass again on success. Without the guard every nested application would
// start its own pass over the host.
let equalityAutoApplyRunning = false;

// Auto-apply matches equality rules as if 'Filter no-progress matches' and
// 'Flexible match' were on and 'Injective match' were off, whatever the panel
// shows: an equality rule only ever asserts equalities, so every match that is
// not already provable is worth applying, and matching up to provable equality
// without injectivity collapses the applications that would assert the very
// same thing. Dropping injectivity can only make an application degenerate (two
// children of the asserted equality collapse onto one host artefact), and such
// an application asserts nothing new, so the no-progress filter below removes it
// before it is applied.
const AUTO_APPLY_MATCH_OPTIONS: MatchOptions = { injective: false, flexible: true };

/**
 * Applies the first equality rule that still has an application which asserts
 * something new, and returns the name of the rule that was applied, or null if
 * no equality rule applies anymore (or the application failed and left the host
 * unchanged, in which case the very same application would be selected again).
 */
function applyNextEqualityRule(): string | null {
    // Raw matches: the redundant and solves-the-goal filters are panel settings
    // and do not restrict what auto-apply does. The no-progress filter is applied
    // here below regardless of its checkbox, since an application that asserts
    // nothing new would otherwise be selected again on every iteration and the
    // pass would never reach a fixpoint.
    for (const entry of computeRuleMatches(AUTO_APPLY_MATCH_OPTIONS)) {
        if (!entry.isEqualityRule) continue;
        const next = untrack(() => filterNoProgressRuleApplications(entry.drawing, getDrawing(), entry.applications))
            .find(app => app.matchedArtefacts.size > 0);
        if (!next) continue;

        // A failed application leaves the host untouched, so the very same
        // application would be selected again; stop instead of looping. Note that
        // a successful application may add no artefact at all, when it merges
        // into an existing equality, so success cannot be read off the host.
        return applyRuleEntry(entry, next) ? entry.name : null;
    }
    return null;
}

/**
 * Summarises a pass: one line per rule, in the order the rules were first
 * applied, with a count for the rules applied more than once.
 */
function formatEqualityAutoApplyToast(appliedNames: string[]): string {
    const counts = new Map<string, number>();
    for (const name of appliedNames) counts.set(name, (counts.get(name) ?? 0) + 1);
    const total = appliedNames.length;
    const header = total === 1
        ? 'Auto-applied 1 equality rule application:'
        : `Auto-applied ${total} equality rule applications:`;
    const lines = [...counts].map(([name, count]) => `- ${name}${count > 1 ? ` (×${count})` : ''}`);
    return `${header}\n${lines.join('\n')}`;
}

/**
 * Applies equality rules (see `isEqualityRule`) until none of them makes
 * progress anymore, matching them with `AUTO_APPLY_MATCH_OPTIONS`. Each
 * iteration asserts an equality that is not already provable in the host, so
 * every step merges two equality classes and the pass reaches a fixpoint after
 * finitely many steps. Each pass ends with a single toast summarising what it
 * applied.
 */
export function runEqualityRuleAutoApply(): void {
    if (!ui.autoApplyEqualityRules || equalityAutoApplyRunning) return;
    withProofUndo(() => {
        equalityAutoApplyRunning = true;
        const appliedNames: string[] = [];
        try {
            for (;;) {
                const name = applyNextEqualityRule();
                if (!name) break;
                appliedNames.push(name);
            }
        } finally {
            equalityAutoApplyRunning = false;
        }
        // Only the outermost pass reports: while the guard is set, the pass that
        // applyRuleEntry triggers on every application is a no-op.
        if (appliedNames.length > 0) {
            pushToast('info', formatEqualityAutoApplyToast(appliedNames));
        }
    });
}

export function applyRuleAt(savedRuleName: string, appIndex: number): void {
    ui.ruleHoverArtefacts = null;
    // Never let the panel's name filter decide which rule can be applied:
    // compute only the rule that was clicked.
    const onlyThisRule = (name: string) => name === savedRuleName;
    let entry = computeRuleApplications(onlyThisRule).find(e => e.name === savedRuleName);
    let app = entry?.applications[appIndex];
    if (!entry || !app) {
        // The panel may only have a preview of a collapsed rule. Fall back to
        // the complete match list if the requested index is beyond it.
        const fullEntry = applyRuleFilters(computeRuleMatches(undefined, undefined, onlyThisRule)).find(e => e.name === savedRuleName);
        entry = fullEntry;
        app = fullEntry?.applications[appIndex];
    }
    if (!entry || !app) return;
    applyRuleEntry(entry, app);
}

/**
 * Applies one rule application, records it, and re-runs the auto-apply pass.
 * Callers pass the application itself, so that the pass can apply a match the
 * panel is not showing without going through panel indices. Reports whether the
 * rule was actually applied: an application that only merges into an existing
 * equality does not add an artefact, so the host's artefact count cannot be
 * used to tell success from failure.
 */
function applyRuleEntry(entry: RuleAppEntry, app: RuleApplication): boolean {
    return withProofUndo(() => {
        ui.ruleHoverArtefacts = null;
        const { name, drawing: ruleDrawing } = entry;
        const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
        const goalWasProved = computeProved(getDrawing());
        let applicationResult: { artefacts: Artefact[]; created: Map<Artefact, Artefact>; derivedNames?: string[]; derived?: DerivedRule[] } | null = null;
        let applied = false;
        try {
            if (entry.isFirstOrder) {
                const result = applyFirstOrderRule(ruleDrawing, getDrawing(), app);
                applicationResult = result;
                applied = true;
                console.log(`Applied '${name}': added ${result.artefacts.length} artefact(s).`);
            } else {
                const result = applySecondOrderRule(ruleDrawing, getDrawing(), app, { hostName: activeName, ruleName: name });
                applicationResult = { artefacts: result.hostArtefacts, created: result.hostCreated, derived: result.derivedRules };
                applied = true;
                console.log(`Applied '${name}': added ${result.hostArtefacts.length} artefact(s), derived ${result.derivedRules.length} drawing(s).`);
                const createdNames: string[] = [];
                for (const derived of result.derivedRules) {
                    let derivedName = derived.name;
                    let suffix = 2;
                    while (drawingStore.getDrawing(derivedName)) {
                        derivedName = `${derived.name} (${suffix})`;
                        suffix++;
                    }
                    drawingStore.addDrawing(derivedName, derived.drawing);
                    drawingStore.setDrawingParent(derivedName, activeName);
                    createdNames.push(derivedName);
                    console.log(`Saved derived drawing '${derivedName}': isRule=${derived.drawing.isRule}, artefacts=${derived.drawing.getArtefacts().length}.`);
                }
                applicationResult.derivedNames = createdNames;
                pushToast('info', `Applied rule '${name}': added ${result.hostArtefacts.length} artefact(s) and created ${createdNames.length} derived drawing(s):\n- ${createdNames.join('\n- ')}`);
            }
            if (applicationResult) {
                const result = applicationResult;
                runRecorderStep(recorder => {
                    recorder.recordRuleApply(
                        ruleDrawing,
                        name,
                        app,
                        getDrawing(),
                        result,
                        activeName,
                        sortStore,
                        entry.reverseOf
                    );
                });
            }
            syncProvedStatus();
            if (!goalWasProved && computeProved(getDrawing())) {
                pushToast('success', 'Goal solved');
            }

        } catch (err) {
            pushToast('error', `Error applying rule '${name}':\n${(err as Error).message}`);
        }
        if (applied) {
            runEqualityRuleAutoApply();
        }
        return applied;
    });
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
