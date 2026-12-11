import { SvelteSet } from 'svelte/reactivity';
import {
    getFirstOrderStatementChildLayer,
    type Artefact
} from '../../../index.svelte.ts';
import {
    ui,
    sortStore,
    drawingStore,
    rocqRecorder,
    getDrawing,
    setDrawing,
    activeRecorder,
    runRecorderStep,
    pushToast
} from '../state.svelte.ts';
import { clearProofUndoHistory } from '../proofUndo.svelte.ts';
import { resetInteractionState } from '../editing';
import {
    splitFirstOrderRecording,
    isCompleteProofScript,
    openCodeExport
} from './proofs';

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
