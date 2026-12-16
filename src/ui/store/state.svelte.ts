import { SvelteSet } from 'svelte/reactivity';
import * as d3 from 'd3';
import {
    SortStore,
    Drawing,
    DrawingStore,
    type Artefact,
    type Layer,
    type DataAttributeValue
} from '../../index.svelte.ts';
import { RocqRecorder } from '../../rocq_recording.svelte.ts';
import type { HrxImportPlan } from '../../hrx/load';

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

export function activeRecorders(): RocqRecorder[] {
    return recorders.filter(r => r.recorder.isActive()).map(r => r.recorder);
}

/** Abandon every in-progress recording without attaching its proof. */
export function discardActiveRecordings(): void {
    for (const { recorder } of recorders) {
        recorder.discard();
    }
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

export type DraftDependencyTarget =
    | { kind: 'dependency'; depKey: string }
    | { kind: 'equality' };

export interface DraftStackFrame {
    parentDraft: DraftArtefact;
    parentPickingFor: string | null;
    target: DraftDependencyTarget;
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
    draftStack: [] as DraftStackFrame[],
    dependencyPickingFor: null as string | null,
    pathPickingFor: null as string | null,
    pathAccumulator: [] as Artefact[],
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
