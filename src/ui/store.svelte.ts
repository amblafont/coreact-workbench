import { untrack } from 'svelte';
import {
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
import {
    allDrawings,
    ruleTag,
    unmarkInvalidRules,
    setActiveDrawing,
    getSelectedDrawingNames,
    downloadDrawingsJson,
    openCodeExport,
    closeCodeExport,
    copyCodeToClipboard,
    uniqueProofDrawingName,
    isCompleteProofScript,
    splitFirstOrderRecording,
    openProofEditor,
    closeProofEditor,
    updateDrawingProof,
    removeDrawingProofs,
    buildAdmittedProof,
    suggestAdmittedProof,
    canMoveDrawingUp,
    canMoveDrawingDown,
    moveDrawingUp,
    moveDrawingDown,
    recordedStatements,
    recordedStatementByDrawing,
    pendingProofCount,
    duplicateDrawing,
    newDrawing,
    importDrawingsFile,
    importHrxFile,
    cancelHrxImport,
    applyHrxImport,
    downloadHrxFile,
    deleteSelectedDrawings,
    renameDrawingName,
    markDrawingAsRule,
    toggleProofRecording,
    toggleExportSelection,
    setExportSelectionAll,
    syncProvedStatus,
    setDrawingReversible,
    type StoreDrawing,
    type RuleTag,
    type RecordedStatementInfo
} from './store/drawings';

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
    clearRuleFilterArtefacts,
    allDrawings,
    ruleTag,
    unmarkInvalidRules,
    setActiveDrawing,
    getSelectedDrawingNames,
    downloadDrawingsJson,
    openCodeExport,
    closeCodeExport,
    copyCodeToClipboard,
    uniqueProofDrawingName,
    isCompleteProofScript,
    splitFirstOrderRecording,
    openProofEditor,
    closeProofEditor,
    updateDrawingProof,
    removeDrawingProofs,
    buildAdmittedProof,
    suggestAdmittedProof,
    canMoveDrawingUp,
    canMoveDrawingDown,
    moveDrawingUp,
    moveDrawingDown,
    recordedStatements,
    recordedStatementByDrawing,
    pendingProofCount,
    duplicateDrawing,
    newDrawing,
    importDrawingsFile,
    importHrxFile,
    cancelHrxImport,
    applyHrxImport,
    downloadHrxFile,
    deleteSelectedDrawings,
    renameDrawingName,
    markDrawingAsRule,
    toggleProofRecording,
    toggleExportSelection,
    setExportSelectionAll,
    syncProvedStatus,
    setDrawingReversible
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
    EqualityMergeValidation,
    StoreDrawing,
    RuleTag,
    RecordedStatementInfo
};
import {
    Drawing,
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
    type Artefact,
    type RuleInstanceRef,
    type RuleApplication,
    type MatchOptions,
    type DerivedRule
} from '../index.svelte.ts';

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
