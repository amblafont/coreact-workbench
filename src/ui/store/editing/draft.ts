import {
    EqualityArtefact,
    type Artefact,
    type DataAttributeValue
} from '../../../index.svelte.ts';
import {
    ui,
    sortStore,
    getDrawing,
    pushToast,
    runRecorderStep,
    stopPositionPicker,
    startPositionPicker,
    type DraftArtefact
} from '../state.svelte.ts';
import { withProofUndo } from '../proofUndo.svelte.ts';
import { equalityChildren } from './helpers.ts';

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

export function cancelDraft(): void {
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
    const depLayerIds = Object.values(draft.dependencies).map(d => d.layerId);
    if (depLayerIds.length === 0) return;
    const best = getDrawing().getBestLayerForDependencies(depLayerIds);
    if (best && best !== draft.layerId) {
        setDraftLayer(best);
    }
}
