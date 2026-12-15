import { SvelteSet } from 'svelte/reactivity';
import {
    Drawing,
    DrawingStore,
    type SavedDrawing,
    type DrawingStoreSnapshotEntry
} from '../../index.svelte.ts';
import type { RocqRecorder, RocqRecorderUndoState } from '../../rocq_recording.svelte.ts';
import {
    ui,
    sortStore,
    drawingStore,
    getDrawing,
    setDrawing,
    activeRecorders,
    pushToast,
    stopPositionPicker
} from './state.svelte.ts';

// ---------------------------------------------------------------------------
// Proof-step undo
//
// While a recording is active, every proof-affecting action takes a checkpoint
// of the whole drawing store and of each recorder before it runs. Undo pops the
// newest checkpoint and rewinds both. Only the last few actions are kept, so a
// recording session cannot grow its memory without bound.
// ---------------------------------------------------------------------------

const PROOF_UNDO_LIMIT = 5;

interface ProofUndoUiState {
    inspectedArtefactId: string | null;
    focusedLayerId: string | null;
}

interface ProofUndoCheckpoint {
    activeDrawingName: string | null;
    /** Serialized active drawing when it is not part of the drawing store. */
    activeDrawingSaved: SavedDrawing | null;
    drawings: DrawingStoreSnapshotEntry[];
    uiState: ProofUndoUiState;
    recorderStates: Array<{ recorder: RocqRecorder; state: RocqRecorderUndoState }>;
    /**
     * Identifies a run of consecutive edits that should undo as one action
     * (e.g. dragging a slider). `null` means the checkpoint is not mergeable.
     */
    coalesceKey: string | null;
}

let proofUndoStack = $state.raw<ProofUndoCheckpoint[]>([]);
let proofUndoDepth = 0;
let proofUndoGeneration = 0;

function captureProofUndoCheckpoint(coalesceKey: string | null): ProofUndoCheckpoint {
    const activeName = ui.activeDrawingName;
    const activeEntry = activeName ? drawingStore.getDrawing(activeName) : undefined;
    return {
        activeDrawingName: activeName,
        activeDrawingSaved: activeEntry
            ? null
            : DrawingStore.drawingToSavedDrawing(activeName ?? 'Unsaved Drawing', getDrawing()),
        drawings: drawingStore.snapshotDrawings(),
        uiState: {
            inspectedArtefactId: ui.inspectedArtefact?.id ?? null,
            focusedLayerId: ui.focusedLayerId
        },
        recorderStates: activeRecorders().map(recorder => ({
            recorder,
            state: recorder.captureUndoState()
        })),
        coalesceKey
    };
}

export function clearProofUndoHistory(): void {
    proofUndoGeneration++;
    if (proofUndoStack.length > 0) {
        proofUndoStack = [];
    }
}

/**
 * Run `action` as one undoable proof step when a recording is active. Nested
 * calls join the enclosing step, so an operation that triggers automatic rule
 * applications or subgoal navigation still undoes in a single click.
 */
export function withProofUndo<T>(
    action: () => T,
    options: { coalesceKey?: string; keep?: (result: T) => boolean } = {}
): T {
    if (proofUndoDepth > 0 || activeRecorders().length === 0) {
        return action();
    }

    const coalesceKey = options.coalesceKey ?? null;
    const top = proofUndoStack[proofUndoStack.length - 1];
    const coalesces = coalesceKey !== null && top?.coalesceKey === coalesceKey;
    const generation = proofUndoGeneration;
    const checkpoint = coalesces ? null : captureProofUndoCheckpoint(coalesceKey);

    proofUndoDepth++;
    let result: T;
    try {
        result = action();
    } finally {
        proofUndoDepth--;
    }

    // An action that stopped the recording (e.g. the final goal closed) has
    // already split the drawing; its checkpoint is no longer meaningful.
    if (generation !== proofUndoGeneration || activeRecorders().length === 0) {
        return result;
    }
    if (checkpoint && (options.keep ? options.keep(result) : true)) {
        const next = [...proofUndoStack, checkpoint];
        proofUndoStack = next.length > PROOF_UNDO_LIMIT
            ? next.slice(next.length - PROOF_UNDO_LIMIT)
            : next;
    }
    return result;
}

export function canUndoProofStep(): boolean {
    return activeRecorders().length > 0 && proofUndoStack.length > 0;
}

export function undoProofStep(): boolean {
    if (activeRecorders().length === 0) {
        return false;
    }
    const checkpoint = proofUndoStack[proofUndoStack.length - 1];
    if (!checkpoint) {
        return false;
    }
    const remaining = proofUndoStack.slice(0, -1);
    // A later edit of the same field must not coalesce with a checkpoint that
    // predates this undo, or the undo would jump across the undone action.
    const newTop = remaining[remaining.length - 1];
    if (newTop && newTop.coalesceKey !== null) {
        remaining[remaining.length - 1] = { ...newTop, coalesceKey: null };
    }
    proofUndoStack = remaining;

    try {
        drawingStore.restoreDrawingsSnapshot(checkpoint.drawings, sortStore);

        const restoredEntry = checkpoint.activeDrawingName
            ? drawingStore.getDrawing(checkpoint.activeDrawingName)
            : undefined;
        if (restoredEntry) {
            setDrawing(restoredEntry.drawing);
        } else if (checkpoint.activeDrawingSaved) {
            // The canvas drawing is not in the store; rewind it in place so
            // live references to it stay valid.
            const rebuilt = DrawingStore.hydrateDrawing(checkpoint.activeDrawingSaved, sortStore);
            getDrawing().adoptStateFrom(rebuilt);
        } else {
            setDrawing(new Drawing(sortStore));
        }
        ui.activeDrawingName = checkpoint.activeDrawingName;

        restoreInteractionStateAfterUndo(checkpoint.uiState);

        for (const { recorder, state } of checkpoint.recorderStates) {
            recorder.restoreUndoState(state);
        }
        return true;
    } catch (err) {
        pushToast('error', `Undo failed: ${(err as Error).message}`);
        return false;
    }
}

function restoreInteractionStateAfterUndo(state: ProofUndoUiState): void {
    ui.draftArtefact = null;
    ui.draftStack = [];
    ui.dependencyPickingFor = null;
    ui.mergeMode = false;
    ui.mergeFirstArtefact = null;
    ui.mergeSecondArtefact = null;
    ui.mergePickingFor = null;
    ui.mergeHoverArtefact = null;
    ui.equalityExtendTarget = null;
    ui.equalityMergeTarget = null;
    ui.equalityMergeSelection = new SvelteSet();
    ui.equalityMergeSurvivor = null;
    ui.menuHoverArtefact = null;
    ui.ruleHoverArtefacts = null;
    stopPositionPicker();

    ui.inspectedArtefact = state.inspectedArtefactId
        ? getDrawing().getArtefactById(state.inspectedArtefactId) ?? null
        : null;
    const focused = state.focusedLayerId;
    ui.focusedLayerId = focused && getDrawing().getLayer(focused) ? focused : null;
    getDrawing().setFocusedLayer(ui.focusedLayerId);
}
