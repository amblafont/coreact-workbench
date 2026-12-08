import { untrack } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import * as d3 from 'd3';
import {
    SortStore,
    Drawing,
    DrawingStore,
    Artefact,
    EqualityArtefact,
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
    type SortDefinition,
    type Layer,
    type DrawingStoreEntry,
    type SavedDrawing,
    type DrawingStoreSnapshotEntry,
    type RuleInstanceRef,
    type RuleApplication,
    type MatchOptions,
    type DataAttributeValue,
    type DerivedRule,
    getAttributeType,
    getSliderMeta,
    getRelativePositionMeta
} from '../index.svelte.ts';
import { RocqRecorder } from '../rocq_recording.svelte.ts';
import type { RocqRecorderUndoState } from '../rocq_recording.svelte.ts';
import {
    analyseHrxArchive,
    applyHrxImportPlan,
    validateHrxPlan,
    type HrxImportPlan
} from '../hrx/load';
import { exportHrx } from '../hrx/export';
import {
    exportDrawingsToRocq,
    drawingExportNames,
    fieldNameSnapshot,
    planFieldRenames,
    ruleTypeInfo,
    newExportRegistry
} from '../rocq_export';
import type { ProofTrace } from '../proof_trace';

// ---------------------------------------------------------------------------
// Core singletons (reactive instances backed by fine-grained $state; derived
// views recompute automatically whenever the signals they read change).
// ---------------------------------------------------------------------------

export const sortStore = new SortStore();
let drawing = $state.raw(new Drawing(sortStore));
export function getDrawing(): Drawing {
    return drawing;
}
export function setDrawing(next: Drawing): void {
    drawing = next;
}
export const drawingStore = new DrawingStore();
export const rocqRecorder = new RocqRecorder();

export type ExportTarget = 'rocq';

// Prover registry: one recorder per export target. Adding a prover means adding
// its `ExportTarget` member, a tab, and an entry here; the recording plumbing
// below (active-recorder selection, step fan-out, failure naming) is generic.
const recorders: Array<{ target: ExportTarget; name: string; recorder: RocqRecorder }> = [
    { target: 'rocq', name: 'Rocq', recorder: rocqRecorder }
];

export function exportTargetLabel(target: ExportTarget): string {
    return recorders.find(r => r.target === target)?.name ?? target;
}

export interface CodeExport {
    names: string[];
    ruleCount: number;
    rocq: string;
}

/** The archive currently being reviewed in the HRX import dialog. */
export interface HrxImportSession {
    fileName: string;
    text: string;
    plan: HrxImportPlan;
}

// The recorder that owns the live recording. With a single registered prover it
// is always the Rocq recorder.
export function activeRecorder(): RocqRecorder {
    const active = activeRecorders();
    return active.length > 0 ? active[0] : rocqRecorder;
}

function activeRecorders(): RocqRecorder[] {
    return recorders.filter(r => r.recorder.isActive()).map(r => r.recorder);
}

function recorderName(recorder: RocqRecorder): string {
    return recorders.find(r => r.recorder === recorder)?.name ?? 'Rocq';
}

// Run a recording step on every active recorder. Failures never roll the
// recording back: the step's effect on the drawing stays applied and the other
// provers keep recording. Each failure is reported by a compact toast that
// names the failing prover.
export function runRecorderStep(run: (recorder: RocqRecorder) => void): void {
    for (const recorder of activeRecorders()) {
        try {
            run(recorder);
        } catch (err) {
            pushToast('error', `${recorderName(recorder)} recording failed: ${(err as Error).message}`);
        }
    }
}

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
function withProofUndo<T>(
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

// ---------------------------------------------------------------------------
// Interaction state (single fine-grained $state object; components read and
// write ui.* directly and track the exact signals they touch)
// ---------------------------------------------------------------------------

export interface DraftDependantsOption {
    artefact: Artefact;
    depKeys: string[];
    selected: boolean;
}

export interface DraftArtefact {
    sortName: string;
    dependencies: Record<string, Artefact>;
    data: Record<string, DataAttributeValue>;
    layerId: string;
    duplicateOf?: Artefact;
    /** Dependants (reverse deps) offered when duplicating; none selected by default. */
    duplicateDependants?: DraftDependantsOption[];
}

export type PositionPicker =
    | { kind: 'draft'; attrName: string }
    | { kind: 'artefact'; id: string; attrName: string };

export type ToastKind = 'info' | 'error' | 'success';

export interface Toast {
    id: number;
    kind: ToastKind;
    message: string;
}

export const ui = $state({
    activeDrawingName: null as string | null,
    inspectedArtefact: null as Artefact | null,
    draftArtefact: null as DraftArtefact | null,
    dependencyPickingFor: null as string | null,
    equalityExtendTarget: null as Artefact | null,
    positionPicker: null as PositionPicker | null,
    focusedLayerId: null as string | null,
    mergeMode: false,
    mergeFirstArtefact: null as Artefact | null,
    mergeSecondArtefact: null as Artefact | null,
    mergePickingFor: null as 'first' | 'second' | null,
    mergeHoverArtefact: null as Artefact | null,
    equalityMergeTarget: null as Artefact | null,
    equalityMergeSelection: new SvelteSet<string>(),
    equalityMergeSurvivor: null as string | null,
    menuHoverArtefact: null as Artefact | null,
    ruleHoverArtefacts: null as Set<Artefact> | null,
    exportSelection: new SvelteSet<string>(),
    toasts: [] as Toast[],
    recordingActive: false,
    exportTarget: 'rocq' as ExportTarget,
    proofEditorName: null as string | null,
    proofEditorRocqDraft: null as string | null,
    codeExport: null as CodeExport | null,
    hrxImport: null as HrxImportSession | null,
    drawingsStoreCollapsed: false,
    leftPanelWidth: 270,
    rightPanelWidth: 270,
    rulesPanelCollapsed: true,
    expandedRuleGroups: new SvelteSet<string>(),
    filterRedundantMatches: true,
    filterNoProgressMatches: true,
    filterInjectiveMatches: true,
    filterFlexibleMatches: false,
    filterSolvesGoalMatches: false,
    autoApplyEqualityRules: false,
    ruleFilterArtefacts: new SvelteSet<Artefact>(),
    ruleFilterPicking: false,
    // Name filter: the textbox value is live and cheap; only committing it
    // (Compute button / Enter) runs the expensive rule matching.
    ruleNameFilter: '',
    computedRuleNameFilter: '',
    // Sort filter for the artefact panel: '*' (the default) lists every declared
    // sort, empty lists only sorts present in the drawing, anything else matches
    // by substring. Still gated by the constructible filter when that is checked.
    artefactSortFilter: '*',
    // Restrict the panel to sorts whose dependencies can be picked from the
    // drawing already; checked by default so unusable sorts stay out of the way.
    constructibleSortsOnly: true,
    // Selected algebraic structure. `null` means no restriction: every rule and
    // sort is available.
    selectedStructure: null as string | null,
    // Bumped when artefact/layer visibility changes so the canvas redraws.
    visibilityTick: 0
});

// ---------------------------------------------------------------------------
// Panel width persistence (localStorage, guarded for non-browser/test envs)
// ---------------------------------------------------------------------------

const PANEL_WIDTH_KEY = 'coreact.panelWidths';

const PANEL_MIN = 180;
const PANEL_MAX = 640;

function clampPanelWidth(value: number | null, fallback: number): number {
    if (value === null || Number.isNaN(value)) return fallback;
    return Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(value)));
}

export function applyPersistedPanelWidths(): void {
    if (typeof localStorage === 'undefined') return;
    try {
        const raw = localStorage.getItem(PANEL_WIDTH_KEY);
        if (!raw) return;
        const widths = JSON.parse(raw) as Partial<{ left: number; right: number }>;
        if (typeof widths.left === 'number') ui.leftPanelWidth = clampPanelWidth(widths.left, 270);
        if (typeof widths.right === 'number') ui.rightPanelWidth = clampPanelWidth(widths.right, 270);
    } catch {
        // Ignore corrupt persisted widths; keep defaults.
    }
}

export function persistPanelWidths(): void {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(PANEL_WIDTH_KEY, JSON.stringify({ left: ui.leftPanelWidth, right: ui.rightPanelWidth }));
    } catch {
        // Ignore storage quota/security failures.
    }
}

// ---------------------------------------------------------------------------
// Toasts (non-blocking replacement for alert()/window.alert)
// ---------------------------------------------------------------------------

let nextToastId = 1;

export function dismissToast(id: number): void {
    ui.toasts = ui.toasts.filter(t => t.id !== id);
}

export function pushToast(kind: ToastKind, message: string): void {
    const id = nextToastId++;
    ui.toasts = [...ui.toasts, { id, kind, message }];
    setTimeout(() => dismissToast(id), kind === 'error' ? 8000 : 4000);
}

// ---------------------------------------------------------------------------
// Derived collections (reactively recomputed by callers from the signals they
// read: drawing artefacts/layers, the drawing store, and the recorder).
// ---------------------------------------------------------------------------

export function allArtefacts(): Artefact[] {
    return getDrawing().getArtefacts();
}
export function allLayers(): Layer[] {
    return getDrawing().getAllLayers();
}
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
// Position picker helpers
// ---------------------------------------------------------------------------

function setBodyCursor(cursor: string): void {
    if (typeof document === 'undefined') return;
    d3.select('body').style('cursor', cursor);
}

export function stopPositionPicker(): void {
    ui.positionPicker = null;
    setBodyCursor('default');
}

export function startPositionPicker(target: PositionPicker): void {
    ui.ruleFilterPicking = false;
    ui.positionPicker = target;
    setBodyCursor('crosshair');
}

function resolvePickerTarget(picker: PositionPicker):
    { sortName: string; data: Record<string, DataAttributeValue>; dependencies: Record<string, Artefact>; isDraft: boolean; artefact: Artefact | null } | null {
    if (picker.kind === 'draft') {
        const draft = ui.draftArtefact;
        if (!draft) return null;
        return {
            sortName: draft.sortName,
            data: draft.data,
            dependencies: draft.dependencies,
            isDraft: true,
            artefact: null
        };
    }
    const artefact = getDrawing().getArtefactById(picker.id);
    if (!artefact) return null;
    return {
        sortName: artefact.sortName,
        data: artefact.data,
        dependencies: artefact.dependencies,
        isDraft: false,
        artefact
    };
}

export function applyPickedPosition(x: number, y: number): void {
    const picker = ui.positionPicker;
    if (!picker) return;
    const target = resolvePickerTarget(picker);
    if (!target) {
        stopPositionPicker();
        return;
    }
    const sortDef = sortStore.getSort(target.sortName);
    const attrType = sortDef?.attributes[picker.attrName];
    const { isDraft } = target;

    if (attrType && getAttributeType(attrType) === 'relativePosition') {
        const rpMeta = getRelativePositionMeta(attrType);
        if (rpMeta) {
            const [depKey, fieldPath] = rpMeta.target.split(".");
            const depArtefact = target.dependencies[depKey];
            if (depArtefact) {
                const depSortDef = sortStore.getSort(depArtefact.sortName);
                const depResolved = depArtefact.getResolvedData(undefined, undefined, depSortDef, (n) => sortStore.getSort(n));
                let depPos: any = depResolved;
                for (const seg of fieldPath.split('.')) depPos = depPos?.[seg];
                if (Array.isArray(depPos) && depPos.length === 2) {
                    const value: [number, number] = [x - depPos[0], y - depPos[1]];
                    if (isDraft) {
                        setDraftDataField(picker.attrName, value);
                    } else if (target.artefact) {
                        setArtefactDataField(target.artefact, picker.attrName, value);
                    }
                    stopPositionPicker();
                    return;
                }
            }
        }
    }
    if (isDraft) {
        setDraftDataField(picker.attrName, [x, y]);
        finalizeDraftIfComplete();
    } else if (target.artefact) {
        setArtefactDataField(target.artefact, picker.attrName, [x, y]);
    }
    stopPositionPicker();
}

export function getSinglePositionAttr(sortDef: SortDefinition): string | null {
    const positionAttrs = Object.entries(sortDef.attributes)
        .filter(([_, type]) => getAttributeType(type) === 'position')
        .map(([name]) => name);
    return positionAttrs.length === 1 ? positionAttrs[0] : null;
}

export function isPositionPickerActive(artefact: Artefact, attrName: string): boolean {
    const picker = ui.positionPicker;
    if (!picker) return false;
    if (picker.attrName !== attrName) return false;
    return picker.kind === 'artefact' && picker.id === artefact.id;
}

export function isDraftPickerActive(attrName: string): boolean {
    const picker = ui.positionPicker;
    if (!picker) return false;
    return picker.kind === 'draft' && picker.attrName === attrName;
}

export function togglePositionPicker(artefact: Artefact, attrName: string): void {
    if (isPositionPickerActive(artefact, attrName)) {
        stopPositionPicker();
    } else {
        startPositionPicker({ kind: 'artefact', id: artefact.id, attrName });
    }
}

export function toggleDraftPicker(attrName: string): void {
    if (isDraftPickerActive(attrName)) {
        stopPositionPicker();
    } else {
        startPositionPicker({ kind: 'draft', attrName });
    }
}

// ---------------------------------------------------------------------------
// Draft artefact helpers (mutations go through `update` so subscribers fire)
// ---------------------------------------------------------------------------

export function findNextUnfilledDependency(draft: DraftArtefact): string | null {
    const sortDef = sortStore.getSort(draft.sortName);
    if (!sortDef) return null;
    for (const [depKey] of Object.entries(sortDef.dependencies)) {
        if (!draft.dependencies[depKey]) {
            return depKey;
        }
    }
    return null;
}

export function setDraftDataField(name: string, value: DataAttributeValue): void {
    const d = ui.draftArtefact;
    if (!d) return;
    const nextData = { ...d.data };
    if (name === 'label' && value === '') {
        delete nextData[name];
    } else {
        nextData[name] = value;
    }
    ui.draftArtefact = { ...d, data: nextData };
}

export function setDraftLayer(layerId: string): void {
    const d = ui.draftArtefact;
    if (!d) return;
    ui.draftArtefact = { ...d, layerId };
}

export function startDraftForSort(sortDef: SortDefinition): void {
    ui.inspectedArtefact = null;
    ui.equalityExtendTarget = null;
    ui.ruleFilterPicking = false;
    cancelMergeMode();
    cancelEqualityMerge();

    const initialData: Record<string, DataAttributeValue> = {};
    for (const [attrName, attrType] of Object.entries(sortDef.attributes)) {
        const typeName = getAttributeType(attrType);
        if (typeName === 'position') {
            initialData[attrName] = [300, 300];
        } else if (typeName === 'relativePosition') {
            initialData[attrName] = [0, 0];
        } else if (typeName === 'slider') {
            const meta = getSliderMeta(attrType);
            initialData[attrName] = meta ? meta.default : 0;
        } else if (typeName === 'number') {
            initialData[attrName] = attrName === 'bend' ? 0 : 2;
        } else if (typeName === 'boolean') {
            initialData[attrName] = false;
        } else if (typeName === 'string') {
            initialData[attrName] = '';
        }
    }

    const focusedId = getDrawing().getFocusedLayerId();
    const allLayersList = getDrawing().getAllLayers();
    const defaultLayerId = focusedId || (allLayersList.length > 0 ? allLayersList[0].id : 'root');

    const draft: DraftArtefact = {
        sortName: sortDef.name,
        dependencies: {},
        data: initialData,
        layerId: defaultLayerId
    };
    ui.draftArtefact = draft;
    stopPositionPicker();

    if (sortDef.name === 'Equality') {
        ui.dependencyPickingFor = 'Equality';
    } else {
        const firstDep = findNextUnfilledDependency(draft);
        ui.dependencyPickingFor = firstDep;
        if (firstDep) {
            const expectedSort = sortDef.dependencies[firstDep];
            const pickableCount = getDrawing().getArtefacts()
                .filter(a => a.sortName === expectedSort)
                .filter(a => !focusedId || a.layerId === focusedId)
                .length;
            if (pickableCount === 0) {
                pushToast('info', `No '${expectedSort}' artefacts to pick yet — create one first.`);
            }
        }
    }

    const singlePositionAttr = getSinglePositionAttr(sortDef);
    if (singlePositionAttr) {
        startPositionPicker({ kind: 'draft', attrName: singlePositionAttr });
    }


}

export function startDuplicateArtefact(art: Artefact): void {
    if (art.sortName === 'Equality') {
        pushToast('error', 'Cannot duplicate an equality artefact.');
        return;
    }
    const sortDef = sortStore.getSort(art.sortName);
    if (!sortDef) {
        pushToast('error', `Sort '${art.sortName}' is not defined.`);
        return;
    }

    ui.inspectedArtefact = null;
    ui.ruleFilterPicking = false;
    cancelMergeMode();
    cancelEqualityMerge();
    stopPositionPicker();

    const copiedData: Record<string, DataAttributeValue> = JSON.parse(JSON.stringify(art.data));

    const duplicateDependants = getDrawing().getDirectDependants(art)
        .filter(d => d.artefact.sortName !== 'Equality' && !(d.artefact instanceof EqualityArtefact))
        .map(d => ({ artefact: d.artefact, depKeys: d.depKeys, selected: false }));

    const draft: DraftArtefact = {
        sortName: art.sortName,
        dependencies: {},
        data: copiedData,
        layerId: art.layerId,
        duplicateOf: art,
        duplicateDependants
    };
    ui.draftArtefact = draft;

    const firstDep = findNextUnfilledDependency(draft);
    ui.dependencyPickingFor = firstDep;


}

export function duplicateArtefactNode(art: Artefact): void {
    startDuplicateArtefact(art);
}

export function cancelDraft(): void {
    ui.draftArtefact = null;
    ui.dependencyPickingFor = null;
    stopPositionPicker();

}

export function selectedDuplicateDependants(draft: DraftArtefact): Artefact[] {
    return (draft.duplicateDependants ?? []).filter(d => d.selected).map(d => d.artefact);
}

export function setDuplicateDependantSelected(artefact: Artefact, selected: boolean): void {
    const draft = ui.draftArtefact;
    if (!draft?.duplicateDependants) return;
    ui.draftArtefact = {
        ...draft,
        duplicateDependants: draft.duplicateDependants.map(d =>
            d.artefact === artefact ? { ...d, selected } : d
        )
    };
}

export function includeTransitiveDuplicateDependants(): void {
    const draft = ui.draftArtefact;
    if (!draft?.duplicateOf || !draft.duplicateDependants) return;
    const selected = draft.duplicateDependants.filter(d => d.selected).map(d => d.artefact);
    if (selected.length === 0) return;
    const transitive = getDrawing().getTransitiveDependants([draft.duplicateOf, ...selected]);
    const existing = new Set(draft.duplicateDependants.map(d => d.artefact));
    const additions = transitive
        .filter(a => !existing.has(a) && a.sortName !== 'Equality' && !(a instanceof EqualityArtefact))
        .map(a => {
            const depKeys = Object.entries(a.dependencies)
                .filter(([, dep]) => dep === draft.duplicateOf || selected.includes(dep) || transitive.includes(dep))
                .map(([k]) => k);
            return { artefact: a, depKeys, selected: false };
        });
    if (additions.length === 0) return;
    ui.draftArtefact = { ...draft, duplicateDependants: [...draft.duplicateDependants, ...additions] };
}

export function createDraftArtefact(): Artefact | null {
    const draft = ui.draftArtefact;
    if (!draft) return null;
    return withProofUndo(() => {
        try {
            const finalDeps: Record<string, Artefact> = { ...draft.dependencies };
            let created: Artefact;
            if (draft.duplicateOf) {
                const alsoDuplicate = selectedDuplicateDependants(draft);
                const dupResult = getDrawing().duplicateArtefacts(draft.duplicateOf, finalDeps, draft.data, draft.layerId, alsoDuplicate);
                created = dupResult.created[0].artefact;
                const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
                runRecorderStep(recorder => {
                    for (const item of dupResult.created) {
                        recorder.recordDuplicate(getDrawing(), item.original, item.artefact, activeName, sortStore);
                    }
                });
            } else {
                created = getDrawing().newArtefact(draft.sortName, finalDeps, draft.data, draft.layerId);
            }
            ui.draftArtefact = null;
            ui.dependencyPickingFor = null;
            stopPositionPicker();

            return created;
        } catch (err) {
            pushToast('error', (err as Error).message);
            return null;
        }
    }, { keep: created => created !== null });
}

export function finalizeDraftIfComplete(): Artefact | null {
    const draft = ui.draftArtefact;
    if (!draft) return null;
    if (!isDraftComplete(draft)) return null;
    const created = createDraftArtefact();
    if (created) {
        selectArtefactToInspect(created);
    }
    return created;
}

export function isDraftComplete(draft: DraftArtefact): boolean {
    const sortDef = sortStore.getSort(draft.sortName);
    if (!sortDef) return false;
    if (draft.sortName === 'Equality') {
        return equalityChildren(draft).length >= 2;
    }
    for (const [depKey] of Object.entries(sortDef.dependencies)) {
        if (!draft.dependencies[depKey]) {
            return false;
        }
    }
    for (const [attrName, _] of Object.entries(sortDef.attributes)) {
        if (draft.data[attrName] === undefined) {
            return false;
        }
    }
    return true;
}

// ---------------------------------------------------------------------------
// Merge helpers
// ---------------------------------------------------------------------------

export function startMergeMode(preselectFirst: Artefact | null = null): void {
    ui.draftArtefact = null;
    ui.dependencyPickingFor = null;
    ui.equalityExtendTarget = null;
    ui.ruleFilterPicking = false;
    ui.mergeHoverArtefact = null;
    cancelEqualityMerge();
    stopPositionPicker();

    ui.mergeMode = true;
    if (preselectFirst && getDrawing().getArtefacts().includes(preselectFirst)) {
        ui.mergeFirstArtefact = preselectFirst;
        ui.mergeSecondArtefact = null;
        ui.mergePickingFor = 'second';
    } else {
        ui.mergeFirstArtefact = null;
        ui.mergeSecondArtefact = null;
        ui.mergePickingFor = 'first';
    }

}

export function cancelMergeMode(): void {
    ui.mergeMode = false;
    ui.mergeFirstArtefact = null;
    ui.mergeSecondArtefact = null;
    ui.mergePickingFor = null;
    ui.mergeHoverArtefact = null;

}

export function selectMergeArtefact(artefact: Artefact): void {
    ui.mergeHoverArtefact = null;
    const first = ui.mergeFirstArtefact;
    const pickingFor = ui.mergePickingFor;
    if (pickingFor === 'first' || !first) {
        ui.mergeFirstArtefact = artefact;
        if (ui.mergeSecondArtefact === artefact) {
            ui.mergeSecondArtefact = null;
        }
        ui.mergePickingFor = 'second';
    } else if (pickingFor === 'second' || first) {
        if (artefact === first) {
            pushToast('error', 'Cannot merge an artefact with itself.');
        } else if (!getDrawing().areDependenciesEqual(first, artefact)) {
            pushToast('error', `Cannot merge: Artefact '${artefact.data.label || artefact.sortName}' does not have matching dependencies.`);
        } else if (isRecordedMerge(first, artefact) && !getDrawing().areProvablyEqual(first, artefact)) {
            pushToast('error', `Cannot merge during proof recording: Artefact '${artefact.data.label || artefact.sortName}' is not provably equal to '${first.data.label || first.sortName}'.`);
        } else {
            ui.mergeSecondArtefact = artefact;
            ui.mergePickingFor = null;
        }
    }

}

// The layers whose artefacts are binders of the recorded lemma type: the root
// layer and the statement's conclusion layer. Premise layers are inlined as
// `assert`s instead, so their artefacts have no binder to rename.
function isRecordedLayer(layerId: string): boolean {
    if (getDrawing().getLayer(layerId)?.parentId === null) {
        return true;
    }
    return layerId === getFirstOrderStatementChildLayer(getDrawing())?.id;
}

// A merge whose survivor sits on a recorded layer is written to the proof as
// `rename` steps, which only make sense when the context already proves the two
// artefacts equal.
export function isRecordedMerge(_a: Artefact, b: Artefact): boolean {
    return activeRecorders().length > 0 && isRecordedLayer(b.layerId);
}

// Whether `a` and `b` may be merged. Outside a recording (or on a layer that is
// not recorded) any pair with matching dependencies may be merged; that asserts
// a new equality. A merge that would emit `rename` steps additionally requires
// the two artefacts to be already provably equal.
export function canMergeArtefacts(a: Artefact, b: Artefact): boolean {
    if (a === b || !getDrawing().areDependenciesEqual(a, b)) return false;
    if (isRecordedMerge(a, b) && !getDrawing().areProvablyEqual(a, b)) return false;
    return true;
}

function mergeArtefactsWithRecording(first: Artefact, second: Artefact): Artefact {
    const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
    const before = isRecordedMerge(first, second)
        ? fieldNameSnapshot(drawingExportNames(getDrawing(), activeName, sortStore))
        : null;
    const mergedResult = getDrawing().mergeArtefacts(first, second);
    if (before) {
        runRecorderStep(recorder => {
            recorder.recordMerge(first.id, second.id, activeName);
        });
        const after = fieldNameSnapshot(drawingExportNames(getDrawing(), activeName, sortStore));
        const renames = planFieldRenames(before, after, first.id);
        if (renames.length > 0) {
            runRecorderStep(recorder => {
                for (const rename of renames) {
                    recorder.recordRename(rename.from, rename.to, activeName);
                }
            });
        }
    }
    return mergedResult;
}

export function performMerge(): void {
    const first = ui.mergeFirstArtefact;
    const second = ui.mergeSecondArtefact;
    if (!first || !second || !canMergeArtefacts(first, second)) return;
    withProofUndo(() => {
        try {
            const mergedResult = mergeArtefactsWithRecording(first, second);
            ui.mergeMode = false;
            ui.mergeFirstArtefact = null;
            ui.mergeSecondArtefact = null;
            ui.mergePickingFor = null;
            ui.mergeHoverArtefact = null;
            ui.inspectedArtefact = mergedResult;

        } catch (err) {
            pushToast('error', (err as Error).message);
        }
    });
}

// ---------------------------------------------------------------------------
// Equality merge helpers
// ---------------------------------------------------------------------------

export interface EqualityMergeValidation {
    children: Artefact[];
    selected: Artefact[];
    survivor: Artefact | null;
    incompatible: Set<string>;
    error: string | null;
}

function artefactLabelForError(art: Artefact): string {
    const label = typeof art.data.label === 'string' ? art.data.label.trim() : '';
    return label || art.sortName;
}

function mergeLayerError(removed: Artefact, survivor: Artefact): string | null {
    for (const art of getDrawing().getArtefacts()) {
        if (art === removed || art === survivor) continue;
        if (!Object.values(art.dependencies).includes(removed)) continue;
        const allowed = getDrawing().getAncestors(art.layerId);
        if (!allowed.has(survivor.layerId)) {
            const survivorLayerName = getDrawing().getLayer(survivor.layerId)?.name || survivor.layerId;
            const artLayerName = getDrawing().getLayer(art.layerId)?.name || art.layerId;
            return `Cannot merge '${artefactLabelForError(removed)}' into '${artefactLabelForError(survivor)}': '${artefactLabelForError(art)}' (in layer '${artLayerName}') depends on it, but target layer '${survivorLayerName}' is not in its lower ancestor layers.`;
        }
    }
    return null;
}

function equalityMergeProblem(child: Artefact, survivor: Artefact): string | null {
    if (!getDrawing().areDependenciesEqual(child, survivor)) {
        return `Cannot merge '${artefactLabelForError(child)}' into '${artefactLabelForError(survivor)}': their dependencies differ.`;
    }
    if (isRecordedMerge(child, survivor) && !getDrawing().areProvablyEqual(child, survivor)) {
        return `Cannot merge '${artefactLabelForError(child)}' into '${artefactLabelForError(survivor)}' during proof recording: they are not provably equal.`;
    }
    return mergeLayerError(child, survivor);
}

export function equalityMergeValidation(eq: Artefact | null = ui.equalityMergeTarget): EqualityMergeValidation {
    const children = eq && (eq.sortName === 'Equality' || eq instanceof EqualityArtefact)
        ? equalityChildren(eq)
        : [];
    const selected = children.filter(c => ui.equalityMergeSelection.has(c.id));
    const survivor = children.find(c => c.id === ui.equalityMergeSurvivor && ui.equalityMergeSelection.has(c.id)) ?? null;
    const incompatible = new Set<string>();
    let error: string | null = null;

    if (selected.length < 2) {
        error = 'Select at least two dependencies to merge.';
    } else if (!survivor) {
        error = 'Choose which dependency to keep.';
    } else {
        for (const child of selected) {
            if (child === survivor) continue;
            const problem = equalityMergeProblem(child, survivor);
            if (problem) {
                incompatible.add(child.id);
                error ??= problem;
            }
        }
    }

    return { children, selected, survivor, incompatible, error };
}

export function startEqualityMerge(eq: Artefact): void {
    if (eq.sortName !== 'Equality') return;
    if (!getDrawing().getArtefacts().includes(eq)) return;
    const children = equalityChildren(eq);
    if (children.length < 2) {
        pushToast('error', 'An equality artefact needs at least two dependencies to merge.');
        return;
    }

    cancelMergeMode();
    ui.draftArtefact = null;
    ui.dependencyPickingFor = null;
    ui.equalityExtendTarget = null;
    ui.ruleFilterPicking = false;
    stopPositionPicker();

    ui.equalityMergeTarget = eq;
    ui.equalityMergeSelection = new SvelteSet(children.map(c => c.id));
    ui.equalityMergeSurvivor = children[0].id;
}

export function cancelEqualityMerge(): void {
    ui.equalityMergeTarget = null;
    ui.equalityMergeSelection = new SvelteSet();
    ui.equalityMergeSurvivor = null;
}

export function toggleEqualityMergeChild(child: Artefact): void {
    const eq = ui.equalityMergeTarget;
    if (!eq) return;
    if (ui.equalityMergeSelection.has(child.id)) {
        ui.equalityMergeSelection.delete(child.id);
    } else {
        ui.equalityMergeSelection.add(child.id);
    }
    if (!ui.equalityMergeSurvivor || !ui.equalityMergeSelection.has(ui.equalityMergeSurvivor)) {
        const selected = equalityChildren(eq).filter(c => ui.equalityMergeSelection.has(c.id));
        ui.equalityMergeSurvivor = selected.length > 0 ? selected[0].id : null;
    }
}

export function setEqualityMergeSurvivor(child: Artefact): void {
    if (!ui.equalityMergeSelection.has(child.id)) return;
    ui.equalityMergeSurvivor = child.id;
}

export function performEqualityMerge(): void {
    const eq = ui.equalityMergeTarget;
    if (!eq) return;
    const validation = equalityMergeValidation(eq);
    if (validation.error || !validation.survivor) {
        pushToast('error', validation.error ?? 'Choose which dependency to keep.');
        return;
    }

    const survivor = validation.survivor;
    withProofUndo(() => {
        try {
            for (const child of validation.selected) {
                if (child === survivor) continue;
                mergeArtefactsWithRecording(child, survivor);
            }
            cancelEqualityMerge();
            ui.inspectedArtefact = getDrawing().getArtefactById(survivor.id) ?? survivor;
        } catch (err) {
            pushToast('error', (err as Error).message);
        }
    });
}

export function mergeBaseOpacityFor(art: Artefact): number {
    const first = ui.mergeFirstArtefact;
    if (art === first || art === ui.mergeSecondArtefact) {
        return 1.0;
    }
    if (first && getDrawing().areDependenciesEqual(first, art)) {
        if (getDrawing().areProvablyEqual(first, art)) {
            return 1.0;
        }
        // A merge that would be recorded requires provable equality, so such a
        // candidate is not selectable and is dimmed like a non-candidate.
        return isRecordedMerge(first, art) ? 0.35 : 0.85;
    }
    if (!first) {
        return 0.85;
    }
    return 0.35;
}

export function isDuplicateEligible(art: Artefact): boolean {
    const draft = ui.draftArtefact;
    const picking = ui.dependencyPickingFor;
    if (!draft?.duplicateOf || !picking) return false;
    const sortDef = sortStore.getSort(draft.sortName);
    const expectedSort = sortDef?.dependencies[picking];
    if (!expectedSort || art.sortName !== expectedSort) return false;
    const origDep = draft.duplicateOf.dependencies[picking];
    if (!origDep) return false;
    return getDrawing().areEqual(origDep, art, draft.layerId);
}

export function isProvablyEqualCandidate(art: Artefact): boolean {
    const first = ui.mergeFirstArtefact;
    if (ui.mergeMode && !!first && art !== first
        && getDrawing().areDependenciesEqual(first, art)
        && getDrawing().areProvablyEqual(first, art)) {
        return true;
    }
    return isDuplicateEligible(art);
}

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

export function getArtefactLabel(art: Artefact): string {
    if (art.sortName === 'Equality') {
        const joined = equalityChildren(art)
            .map(c => c.data.label || c.sortName)
            .join(' = ');
        if (joined) return joined;
    }
    if (art.data.label) return art.data.label;
    return '(unnamed)';
}

export function equalityChildren(art: { dependencies: Record<string, Artefact> }): Artefact[] {
    return Object.values(art.dependencies);
}

// Sort-filter semantics for the artefact panel: empty shows only sorts used by
// the drawing, '*' shows all declared sorts (including unused ones), and any
// other text is a case-insensitive substring of the sort name. Equality is a
// built-in pseudo-sort whose artefacts are never subject to this filter.
export function sortFilterMatches(name: string, query: string, hasArtefacts: boolean): boolean {
    if (name === 'Equality') return true;
    const needle = query.trim().toLowerCase();
    if (needle === '') return hasArtefacts;
    if (needle === '*') return true;
    return name.toLowerCase().includes(needle);
}

// A sort is constructible when each of its dependency sorts already has an
// artefact in the drawing, so a draft can be filled by picking them. Sorts with
// no dependencies (including the built-in Equality sort) are always
// constructible.
export function isSortConstructible(sortDef: SortDefinition, presentSorts: Set<string>): boolean {
    return Object.values(sortDef.dependencies).every(dep => presentSorts.has(dep));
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

// ---------------------------------------------------------------------------
// Drawing / rule helpers used by the UI
// ---------------------------------------------------------------------------

export function resetInteractionState(): void {
    ui.inspectedArtefact = null;
    ui.ruleFilterPicking = false;
    ui.ruleFilterArtefacts.clear();
    ui.focusedLayerId = null;
    getDrawing().setFocusedLayer(null);
    ui.draftArtefact = null;
    ui.dependencyPickingFor = null;
    ui.equalityExtendTarget = null;
    ui.mergeMode = false;
    ui.mergeFirstArtefact = null;
    ui.mergeSecondArtefact = null;
    ui.mergePickingFor = null;
    ui.mergeHoverArtefact = null;
    ui.equalityMergeTarget = null;
    ui.equalityMergeSelection = new SvelteSet();
    ui.equalityMergeSurvivor = null;
    ui.menuHoverArtefact = null;
    ui.ruleHoverArtefacts = null;
    stopPositionPicker();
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

// ---------------------------------------------------------------------------
// Artefact inspection / data editing helpers
// ---------------------------------------------------------------------------

export function selectArtefactToInspect(art: Artefact): void {
    const nowInspected = ui.inspectedArtefact !== art;
    ui.inspectedArtefact = nowInspected ? art : null;
    if (nowInspected) {
        ui.draftArtefact = null;
        ui.dependencyPickingFor = null;
        stopPositionPicker();
    }

}

function dataValuesEqual(a: DataAttributeValue | null, b: DataAttributeValue | null): boolean {
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) &&
            Array.isArray(b) &&
            a.length === b.length &&
            a.every((item, index) => item === b[index]);
    }
    return a === b;
}

export function setArtefactDataField(art: Artefact, name: string, value: DataAttributeValue): void {
    if (name === 'label') {
        setInspectedLabel(art, typeof value === 'string' ? value : '');
        return;
    }
    const hadValue = Object.prototype.hasOwnProperty.call(art.data, name);
    const oldValue = hadValue ? art.data[name] as DataAttributeValue : null;
    const newValue = value;
    if (newValue === null) {
        if (!hadValue) return;
        withProofUndo(() => {
            delete art.data[name];
            if (activeRecorders().length > 0) {
                const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
                runRecorderStep(recorder => {
                    recorder.recordDataChange(activeName, art.id, name, newValue);
                });
            }
        }, { coalesceKey: `data:${art.id}:${name}` });
        return;
    }
    if (hadValue && dataValuesEqual(oldValue, newValue)) {
        return;
    }
    withProofUndo(() => {
        art.data[name] = newValue;
        if (activeRecorders().length > 0) {
            const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
            runRecorderStep(recorder => {
                recorder.recordDataChange(activeName, art.id, name, newValue);
            });
        }
    }, { coalesceKey: `data:${art.id}:${name}` });
}

export function setInspectedLabel(art: Artefact, rawLabel: string): void {
    const target = rawLabel.trim();
    const activeName = ui.activeDrawingName ?? 'Unsaved Drawing';
    const isRootLayer = art.layerId === 'root' || getDrawing().getLayer(art.layerId)?.parentId === null;
    const oldLabel = typeof art.data.label === 'string' ? art.data.label : null;
    const oldLabelValue = Object.prototype.hasOwnProperty.call(art.data, 'label')
        ? art.data.label as DataAttributeValue
        : null;
    const newLabel = target === '' ? null : target;
    if (dataValuesEqual(oldLabelValue, newLabel)) {
        return;
    }
    const recording = activeRecorders().length > 0;
    withProofUndo(() => {
        const before = recording && isRootLayer
            ? fieldNameSnapshot(drawingExportNames(getDrawing(), activeName, sortStore))
            : null;
        if (newLabel === null) {
            delete art.data.label;
        } else {
            art.data.label = newLabel;
        }
        if (!recording) {
            return;
        }
        if (before) {
            const after = fieldNameSnapshot(drawingExportNames(getDrawing(), activeName, sortStore));
            runRecorderStep(recorder => {
                recorder.recordLabelChange(activeName, art.id, oldLabel, newLabel, before, after);
            });
        } else {
            runRecorderStep(recorder => {
                recorder.recordDataChange(activeName, art.id, 'label', newLabel);
            });
        }
    }, { coalesceKey: `data:${art.id}:label` });
}

export function setArtefactLayer(art: Artefact, targetLayerId: string): void {
    if (art.layerId === targetLayerId) return;
    withProofUndo(() => {
        const updated = getDrawing().setArtefactLayer(art, targetLayerId);
        pruneStaleArtefactRefs();
        if (updated.length === 0) return;

        const layerName = getDrawing().getLayer(targetLayerId)?.name ?? targetLayerId;
        const labels = updated.map(a => `'${getArtefactLabel(a)}'`).join(', ');
        pushToast('info', `Moved ${labels} to layer '${layerName}' as well, to keep the layers consistent.`);
    });
}

function autoSelectLayerFromDependencies(): void {
    const draft = ui.draftArtefact;
    if (!draft) return;
    const depLayerIds = Object.values(draft.dependencies).map(d => d.layerId);
    if (depLayerIds.length === 0) return;
    const best = getDrawing().getBestLayerForDependencies(depLayerIds);
    if (best && best !== draft.layerId) {
        setDraftLayer(best);
    }
}

export function pickDraftDependency(artefact: Artefact): void {
    const draft = ui.draftArtefact;
    const picking = ui.dependencyPickingFor;
    if (!draft || !picking) return;

    if (draft.sortName === 'Equality') {
        const existingItems = equalityChildren(draft);
        if (existingItems.length > 0 && existingItems[0].sortName !== artefact.sortName) {
            pushToast('error', `Equality artefact requires all elements to be of sort '${existingItems[0].sortName}', but selected '${artefact.sortName}'.`);
            return;
        }
        const nextIdx = Object.keys(draft.dependencies).length;
        ui.draftArtefact = { ...draft, dependencies: { ...draft.dependencies, [`${nextIdx}`]: artefact } };

        autoSelectLayerFromDependencies();
        return;
    }

    const sortDef = sortStore.getSort(draft.sortName);
    const expectedSort = sortDef?.dependencies[picking];
    if (expectedSort && artefact.sortName === expectedSort) {
        if (draft.duplicateOf) {
            const origDep = draft.duplicateOf.dependencies[picking];
            if (!origDep) {
                pushToast('error', `Original artefact is missing dependency '${picking}'.`);
                return;
            }
            if (!getDrawing().areEqual(origDep, artefact, draft.layerId)) {
                pushToast('error', `Selected dependency '${artefact.data.label || artefact.sortName}' is not provably equal to the original dependency '${origDep.data.label || origDep.sortName}'.`);
                return;
            }
        }
        if (draft) {
            ui.draftArtefact = { ...draft, dependencies: { ...draft.dependencies, [picking]: artefact } };
        }
        ui.dependencyPickingFor = findNextUnfilledDependency(ui.draftArtefact as DraftArtefact);

        // Auto-activate picker for relativePosition attrs targeting this dep key
        if (sortDef) {
            for (const [attrName, attrType] of Object.entries(sortDef.attributes)) {
                if (getAttributeType(attrType) !== 'relativePosition') continue;
                const rpMeta = getRelativePositionMeta(attrType);
                if (!rpMeta || rpMeta.target.split('.')[0] !== picking) continue;
                startPositionPicker({ kind: 'draft', attrName });
                break;
            }
        }
        autoSelectLayerFromDependencies();
        finalizeDraftIfComplete();
    } else {
        pushToast('error', `Expected sort '${expectedSort}', but selected '${artefact.sortName}'.`);
    }
}

export function toggleEqualityExtend(eq: Artefact): void {
    if (eq.sortName !== 'Equality') return;
    if (ui.equalityExtendTarget === eq) {
        ui.equalityExtendTarget = null;
        return;
    }
    cancelEqualityMerge();
    ui.equalityExtendTarget = eq;
    ui.ruleFilterPicking = false;
    ui.dependencyPickingFor = null;
}

export function pickEqualityDependency(art: Artefact): void {
    const eq = ui.equalityExtendTarget;
    if (!eq || art === eq) return;
    const children = equalityChildren(eq);
    if (children.length > 0 && children[0].sortName !== art.sortName) {
        pushToast('error', `Equality artefact requires all elements to be of sort '${children[0].sortName}', but selected '${art.sortName}'.`);
        return;
    }
    try {
        withProofUndo(() => {
            const result = getDrawing().newEqualityArtefact([...children, art], eq.layerId);
            const resolved = getDrawing().getArtefactById(eq.id);
            if (!resolved) {
                ui.equalityExtendTarget = result;
            }
        });
    } catch (err) {
        pushToast('error', (err as Error).message);
    }
}

export function removeArtefactNode(artefact: Artefact, parentArtefact: Artefact | null = null): void {
    withProofUndo(() => {
        if (parentArtefact && parentArtefact.sortName === 'Equality') {
            getDrawing().removeEqualityChild(parentArtefact, artefact);
        } else {
            getDrawing().removeArtefact(artefact);
        }
        pruneStaleArtefactRefs();
    });
}

// Clear interaction state that references artefacts no longer present in the
// drawing. This is a validity sweep rather than a check against the removed
// artefact on purpose: removeArtefact also removes every transitive dependent,
// so the inspected/picked artefact can disappear as collateral without being
// the node the user deleted.
function pruneStaleArtefactRefs(): void {
    const inspected = ui.inspectedArtefact;
    if (inspected && !getDrawing().getArtefactById(inspected.id)) {
        ui.inspectedArtefact = null;
    }
    const extendTarget = ui.equalityExtendTarget;
    if (extendTarget && !getDrawing().getArtefactById(extendTarget.id)) {
        ui.equalityExtendTarget = null;
    }
    const equalityMergeTarget = ui.equalityMergeTarget;
    if (equalityMergeTarget && !getDrawing().getArtefactById(equalityMergeTarget.id)) {
        cancelEqualityMerge();
    } else if (equalityMergeTarget) {
        const childIds = new Set(equalityChildren(equalityMergeTarget).map(c => c.id));
        for (const id of [...ui.equalityMergeSelection]) {
            if (!childIds.has(id)) ui.equalityMergeSelection.delete(id);
        }
        if (ui.equalityMergeSurvivor && !ui.equalityMergeSelection.has(ui.equalityMergeSurvivor)) {
            const firstSelected = equalityChildren(equalityMergeTarget).find(c => ui.equalityMergeSelection.has(c.id));
            ui.equalityMergeSurvivor = firstSelected?.id ?? null;
        }
    }
    const picker = ui.positionPicker;
    if (picker?.kind === 'artefact' && !getDrawing().getArtefactById(picker.id)) {
        stopPositionPicker();
    }
    for (const art of [...ui.ruleFilterArtefacts]) {
        if (!isRuleFilterableArtefact(art)) {
            ui.ruleFilterArtefacts.delete(art);
        }
    }
}

function hasSameSortLayerNeighbour(artefact: Artefact, delta: -1 | 1): boolean {
    const arts = getDrawing().getArtefacts();
    const idx = arts.indexOf(artefact);
    if (idx === -1) return false;
    let i = idx + delta;
    while (i >= 0 && i < arts.length) {
        const other = arts[i];
        if (other.sortName === artefact.sortName && other.layerId === artefact.layerId) return true;
        i += delta;
    }
    return false;
}

export function canMoveArtefactUp(artefact: Artefact): boolean {
    return hasSameSortLayerNeighbour(artefact, -1);
}

export function canMoveArtefactDown(artefact: Artefact): boolean {
    return hasSameSortLayerNeighbour(artefact, 1);
}

export function moveArtefactUp(artefact: Artefact): void {
    withProofUndo(() => {
        try {
            getDrawing().moveArtefact(artefact, -1);

        } catch (err) {
            pushToast('error', (err as Error).message);
        }
    });
}

export function moveArtefactDown(artefact: Artefact): void {
    withProofUndo(() => {
        try {
            getDrawing().moveArtefact(artefact, 1);

        } catch (err) {
            pushToast('error', (err as Error).message);
        }
    });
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

export function onArtefactNodeClick(art: Artefact): void {
    if (ui.ruleFilterPicking) {
        toggleRuleFilterArtefact(art);
        return;
    }
    if (ui.mergeMode) {
        selectMergeArtefact(art);
        return;
    }
    if (ui.equalityExtendTarget) {
        if (art.sortName === 'Equality' && art !== ui.equalityExtendTarget && getDrawing().getArtefacts().includes(art)) {
            toggleEqualityExtend(art);
        } else {
            pickEqualityDependency(art);
        }
        return;
    }
    if (ui.dependencyPickingFor && ui.draftArtefact) {
        pickDraftDependency(art);
        return;
    }
    selectArtefactToInspect(art);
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

// ---------------------------------------------------------------------------
// Layer helpers
// ---------------------------------------------------------------------------

export function addRootLayer(): void {
    const name = prompt('Enter name for new root layer:', 'New Root Layer');
    if (name && name.trim()) {
        withProofUndo(() => {
            const id = `layer-${Date.now().toString(36)}`;
            getDrawing().addLayer(id, name.trim(), null, '#9b59b6', true);
        });
    }
}

export function addChildLayer(layer: { id: string; name: string }): void {
    const childName = prompt(`Enter name for child layer above '${layer.name}':`, `Child of ${layer.name}`);
    if (childName && childName.trim()) {
        withProofUndo(() => {
            const childId = `layer-${Date.now().toString(36)}`;
            const randomColor = `#${Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0')}`;
            getDrawing().addLayer(childId, childName.trim(), layer.id, randomColor, true);
        });
    }
}

export function renameLayer(layer: { id: string; name: string }): void {
    const newName = prompt(`Enter new name for layer '${layer.name}':`, layer.name);
    if (newName && newName.trim() && newName.trim() !== layer.name) {
        withProofUndo(() => {
            layer.name = newName.trim();
        });
    }
}

export function deleteLayer(layer: { id: string; name: string }): void {
    const descendants = getDrawing().getDescendants(layer.id);
    const msg = descendants.size > 1
        ? `Delete '${layer.name}' and its ${descendants.size - 1} child layer(s)? All associated artefacts will be removed!`
        : `Delete layer '${layer.name}'?`;
    if (confirm(msg)) {
        withProofUndo(() => {
            getDrawing().removeLayer(layer.id);
            if (ui.focusedLayerId && descendants.has(ui.focusedLayerId!)) {
                ui.focusedLayerId = null;
            }
        });
    }
}

export function duplicateLayer(layer: { id: string; name: string }): void {
    const descendants = getDrawing().getDescendants(layer.id);
    const artefactCount = getDrawing().getArtefacts().filter(art => descendants.has(art.layerId)).length;
    const scope = descendants.size > 1
        ? `${descendants.size - 1} child layer(s) and ${artefactCount} artefact(s)`
        : `${artefactCount} artefact(s)`;
    const newName = prompt(
        `Enter name for the copy of '${layer.name}' (its ${scope} are copied too):`,
        `${layer.name} (copy)`
    );
    if (!newName || !newName.trim()) return;
    withProofUndo(() => {
        try {
            getDrawing().duplicateLayerSubtree(layer.id, newName.trim());
        } catch (err) {
            pushToast('error', (err as Error).message);
        }
    });
}

export function toggleLayerVisibility(layer: { id: string; visible: boolean }): void {
    withProofUndo(() => {
        layer.visible = !layer.visible;
        ui.visibilityTick++;
    });
}

export function toggleArtefactVisibility(art: { visible: boolean }): void {
    withProofUndo(() => {
        art.visible = !art.visible;
        ui.visibilityTick++;
    });
}

export function setArtefactsVisibility(artefacts: Array<{ visible: boolean }>, visible: boolean): void {
    withProofUndo(() => {
        for (const art of artefacts) {
            art.visible = visible;
        }
        ui.visibilityTick++;
    });
}

export function toggleLayerFocus(layerId: string): void {
    const current = ui.focusedLayerId;
    if (current === layerId) {
        ui.focusedLayerId = null;
        getDrawing().setFocusedLayer(null);
    } else {
        ui.focusedLayerId = layerId;
        getDrawing().setFocusedLayer(layerId);
    }

}

export function setLayerColor(layer: { id: string; color: string; colorEnabled: boolean }, color: string): void {
    withProofUndo(() => {
        layer.color = color;
        layer.colorEnabled = true;
    });
}

export function toggleLayerColorEnabled(layer: { id: string; colorEnabled: boolean }, checked: boolean): void {
    withProofUndo(() => {
        layer.colorEnabled = checked;
    });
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

// Root-layer, non-equality host artefacts are the only ones that can appear in
// a match's `hostArtefacts`, so they are the only selectable filter artefacts.
export function isRuleFilterableArtefact(art: Artefact): boolean {
    if (art.sortName === 'Equality') return false;
    if (!getDrawing().getArtefacts().includes(art)) return false;
    return getDrawing().getAllLayers().some(layer => layer.parentId === null && layer.id === art.layerId);
}

export function selectedRuleFilterArtefacts(): Artefact[] {
    return getDrawing().getArtefacts().filter(art => ui.ruleFilterArtefacts.has(art));
}

export function toggleRuleFilterPicking(): void {
    ui.ruleFilterPicking = !ui.ruleFilterPicking;
    if (ui.ruleFilterPicking) {
        cancelMergeMode();
        ui.equalityExtendTarget = null;
        ui.dependencyPickingFor = null;
        ui.inspectedArtefact = null;
        stopPositionPicker();
    }
}

export function toggleRuleFilterArtefact(art: Artefact): void {
    if (!isRuleFilterableArtefact(art)) {
        pushToast('info', 'Only artefacts in a root layer can be used in the rules filter.');
        return;
    }
    if (ui.ruleFilterArtefacts.has(art)) {
        ui.ruleFilterArtefacts.delete(art);
    } else {
        ui.ruleFilterArtefacts.add(art);
    }
}

export function removeRuleFilterArtefact(art: Artefact): void {
    ui.ruleFilterArtefacts.delete(art);
}

export function clearRuleFilterArtefacts(): void {
    ui.ruleFilterArtefacts.clear();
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
