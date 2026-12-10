import { SvelteSet } from 'svelte/reactivity';
import {
    Drawing,
    DrawingStore,
    generateFirstOrderReverseRules,
    getFirstOrderStatementChildLayer,
    type SortStore,
    type Artefact,
    type DrawingStoreEntry
} from '../../index.svelte.ts';
import {
    analyseHrxArchive,
    applyHrxImportPlan,
    validateHrxPlan
} from '../../hrx/load';
import { exportHrx } from '../../hrx/export';
import {
    exportDrawingsToRocq,
    drawingExportNames,
    ruleTypeInfo,
    newExportRegistry
} from '../../rocq_export';
import type { ProofTrace } from '../../proof_trace';
import {
    ui,
    sortStore,
    drawingStore,
    rocqRecorder,
    getDrawing,
    setDrawing,
    activeRecorder,
    discardActiveRecordings,
    runRecorderStep,
    pushToast,
    exportTargetLabel,
    type ExportTarget
} from './state.svelte.ts';
import { clearProofUndoHistory } from './proofUndo.svelte.ts';
import { resetInteractionState } from './editing';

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
    drawingStore.addDrawing(name, snapshot, entry.structureName);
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

export async function importDrawingsFile(file: File): Promise<void> {
    await importHrxFile(file);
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
