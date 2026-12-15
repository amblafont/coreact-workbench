import { SvelteSet } from 'svelte/reactivity';
import {
    EqualityArtefact,
    getFirstOrderStatementChildLayer,
    type Artefact
} from '../../../index.svelte.ts';
import {
    drawingExportNames,
    fieldNameSnapshot,
    planFieldRenames
} from '../../../rocq_export';
import {
    ui,
    sortStore,
    getDrawing,
    pushToast,
    runRecorderStep,
    activeRecorders,
    stopPositionPicker
} from '../state.svelte.ts';
import { withProofUndo } from '../proofUndo.svelte.ts';
import { equalityChildren } from './helpers.ts';
import { isDuplicateEligible, clearDraftStack } from './draft.ts';

export function startMergeMode(preselectFirst: Artefact | null = null): void {
    ui.draftArtefact = null;
    clearDraftStack();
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
    clearDraftStack();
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

export function isProvablyEqualCandidate(art: Artefact): boolean {
    const first = ui.mergeFirstArtefact;
    if (ui.mergeMode && !!first && art !== first
        && getDrawing().areDependenciesEqual(first, art)
        && getDrawing().areProvablyEqual(first, art)) {
        return true;
    }
    return isDuplicateEligible(art);
}
