import { SvelteSet } from 'svelte/reactivity';
import {
    EqualityArtefact,
    getAttributeType,
    getSliderMeta,
    getRelativePositionMeta,
    getFirstOrderStatementChildLayer,
    type Artefact,
    type SortDefinition,
    type DataAttributeValue
} from '../../index.svelte.ts';
import {
    drawingExportNames,
    fieldNameSnapshot,
    planFieldRenames
} from '../../rocq_export';
import {
    ui,
    sortStore,
    getDrawing,
    pushToast,
    runRecorderStep,
    activeRecorders,
    startPositionPicker,
    stopPositionPicker,
    type DraftArtefact,
    type PositionPicker
} from './state.svelte.ts';
import { withProofUndo } from './proofUndo.svelte.ts';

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
    if (!expectedSort || (art.sortName !== expectedSort && sortStore.getSort(art.sortName) !== sortStore.getSort(expectedSort))) return false;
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
