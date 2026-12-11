import {
    Drawing,
    getFirstOrderStatementChildLayer,
    type SortStore,
    type DrawingStoreEntry
} from '../../../index.svelte.ts';
import {
    exportDrawingsToRocq,
    drawingExportNames,
    ruleTypeInfo,
    newExportRegistry
} from '../../../rocq_export';
import type { ProofTrace } from '../../../proof_trace';
import {
    ui,
    sortStore,
    drawingStore,
    pushToast,
    exportTargetLabel,
    type ExportTarget
} from '../state.svelte.ts';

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
