import {
    EqualityArtefact,
    getAttributeType,
    getRelativePositionMeta,
    getSliderMeta,
    type Artefact,
    type DataAttributeValue,
    type SortDefinition
} from '../../../index.svelte.ts';
import { isChainPath } from '../../../core/chainPaths';
import {
    ui,
    sortStore,
    getDrawing,
    pushToast,
    runRecorderStep,
    stopPositionPicker,
    startPositionPicker,
    type DraftArtefact,
    type DraftDependencyTarget
} from '../state.svelte.ts';
import { withProofUndo } from '../proofUndo.svelte.ts';
import { equalityChildren, getSinglePositionAttr } from './helpers.ts';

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

function cloneDraft(draft: DraftArtefact): DraftArtefact {
    return {
        ...draft,
        dependencies: { ...draft.dependencies },
        data: { ...draft.data },
        duplicateDependants: draft.duplicateDependants?.map(d => ({ ...d }))
    };
}

export function clearDraftStack(): void {
    ui.draftStack = [];
}

export function makeInitialDraftData(sortDef: SortDefinition): Record<string, DataAttributeValue> {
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
        } else if (typeName === 'color') {
            initialData[attrName] = '#cccccc';
        } else if (typeName === 'penStyle') {
            initialData[attrName] = 'solid';
        }
    }
    return initialData;
}

export function beginDraft(sortDef: SortDefinition, layerId: string): DraftArtefact {
    const draft: DraftArtefact = {
        sortName: sortDef.name,
        dependencies: {},
        data: makeInitialDraftData(sortDef),
        layerId
    };
    ui.draftArtefact = draft;
    ui.dependencyPickingFor = sortDef.name === 'Equality' ? 'Equality' : findNextUnfilledDependency(draft);
    return draft;
}

export function cancelDraft(): void {
    const stack = ui.draftStack;
    if (stack.length > 0) {
        const frame = stack[stack.length - 1];
        ui.draftStack = stack.slice(0, -1);
        ui.draftArtefact = frame.parentDraft;
        ui.dependencyPickingFor = frame.parentPickingFor;
        stopPositionPicker();
        return;
    }
    ui.draftArtefact = null;
    ui.dependencyPickingFor = null;
    stopPositionPicker();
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

function assignCreatedDependency(parent: DraftArtefact, target: DraftDependencyTarget, created: Artefact): DraftArtefact {
    if (target.kind === 'dependency') {
        return { ...parent, dependencies: { ...parent.dependencies, [target.depKey]: created } };
    }
    const nextIdx = Object.keys(parent.dependencies).length;
    return { ...parent, dependencies: { ...parent.dependencies, [`${nextIdx}`]: created } };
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

            const stack = ui.draftStack;
            if (stack.length > 0) {
                const frame = stack[stack.length - 1];
                ui.draftStack = stack.slice(0, -1);
                const parent = assignCreatedDependency(frame.parentDraft, frame.target, created);
                ui.draftArtefact = parent;
                ui.dependencyPickingFor = frame.target.kind === 'equality'
                    ? 'Equality'
                    : findNextUnfilledDependency(parent);
                stopPositionPicker();
                autoSelectLayerFromDependencies();

                if (frame.target.kind === 'dependency') {
                    const depKey = frame.target.depKey;
                    const parentSortDef = sortStore.getSort(parent.sortName);
                    if (parentSortDef) {
                        for (const [attrName, attrType] of Object.entries(parentSortDef.attributes)) {
                            if (getAttributeType(attrType) !== 'relativePosition') continue;
                            const rpMeta = getRelativePositionMeta(attrType);
                            if (!rpMeta || rpMeta.target.split('.')[0] !== depKey) continue;
                            startPositionPicker({ kind: 'draft', attrName });
                            break;
                        }
                    }
                }

                return created;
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

export function canCreateDependencyOnTheFly(draft: DraftArtefact, depKey: string): boolean {
    if (draft.duplicateOf) return false;
    if (draft.sortName === 'Equality') return false;
    const sortDef = sortStore.getSort(draft.sortName);
    const expectedSort = sortDef?.dependencies[depKey];
    if (!expectedSort || expectedSort === 'Equality') return false;
    return !!sortStore.getSort(expectedSort);
}

export function canCreateEqualityDependencyOnTheFly(draft: DraftArtefact): boolean {
    if (draft.duplicateOf) return false;
    if (draft.sortName !== 'Equality') return false;
    const first = equalityChildren(draft)[0];
    if (!first || first.sortName === 'Equality') return false;
    return !!sortStore.getSort(first.sortName);
}

export function startNestedDependencyDraft(target: DraftDependencyTarget): void {
    const draft = ui.draftArtefact;
    if (!draft) return;

    let expectedSortName: string | null = null;
    if (target.kind === 'dependency') {
        if (!canCreateDependencyOnTheFly(draft, target.depKey)) {
            pushToast('error', 'Cannot create this dependency on the fly.');
            return;
        }
        expectedSortName = sortStore.getSort(draft.sortName)?.dependencies[target.depKey] ?? null;
    } else {
        if (!canCreateEqualityDependencyOnTheFly(draft)) {
            pushToast('error', 'Select one artefact first to determine the equality sort.');
            return;
        }
        expectedSortName = equalityChildren(draft)[0]?.sortName ?? null;
    }

    if (!expectedSortName) return;
    const sortDef = sortStore.getSort(expectedSortName);
    if (!sortDef) {
        pushToast('error', `Unknown sort '${expectedSortName}'.`);
        return;
    }

    ui.draftStack = [...ui.draftStack, {
        parentDraft: cloneDraft(draft),
        parentPickingFor: ui.dependencyPickingFor,
        target
    }];
    stopPositionPicker();
    beginDraft(sortDef, draft.layerId);
    const singlePositionAttr = getSinglePositionAttr(sortDef);
    if (singlePositionAttr) {
        startPositionPicker({ kind: 'draft', attrName: singlePositionAttr });
    }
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

export function autoSelectLayerFromDependencies(): void {
    const draft = ui.draftArtefact;
    if (!draft) return;
    const depLayerIds = Object.values(draft.dependencies).flatMap(d =>
        isChainPath(d) ? d.elements.map(el => el.layerId) : [d.layerId]
    );
    if (depLayerIds.length === 0) return;
    const best = getDrawing().getBestLayerForDependencies(depLayerIds);
    if (best && best !== draft.layerId) {
        setDraftLayer(best);
    }
}
