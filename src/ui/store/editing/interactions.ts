import { SvelteSet } from 'svelte/reactivity';
import {
    EqualityArtefact,
    getAttributeType,
    getRelativePositionMeta,
    getSliderMeta,
    type Artefact,
    type DataAttributeValue,
    type SortDefinition
} from '../../../index.svelte.ts';
import {
    createChainPath,
    isChainPath,
    isContiguousPath,
    pathElementEndpoints
} from '../../../core/chainPaths';
import {
    ui,
    sortStore,
    getDrawing,
    pushToast,
    stopPositionPicker,
    startPositionPicker,
    type DraftArtefact,
    type PositionPicker
} from '../state.svelte.ts';
import {
    autoSelectLayerFromDependencies,
    clearDraftStack,
    createDraftArtefact,
    findNextUnfilledDependency,
    isDraftComplete,
    setDraftDataField
} from './draft.ts';
import { cancelEqualityMerge, cancelMergeMode, selectMergeArtefact } from './merge.ts';
import { pickEqualityDependency, selectArtefactToInspect, setArtefactDataField, toggleEqualityExtend } from './artefact.ts';
import { getSinglePositionAttr } from './helpers.ts';
import { toggleRuleFilterArtefact } from './ruleFilter.ts';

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

/**
 * Moves the currently inspected artefact to (x, y) when it has exactly one
 * ordinary `position` field. Returns true when a move was applied.
 */
export function moveInspectedArtefactTo(x: number, y: number): boolean {
    const art = ui.inspectedArtefact;
    if (!art) return false;
    if (!getDrawing().getArtefacts().includes(art)) return false;
    const sortDef = sortStore.getSort(art.sortName);
    if (!sortDef) return false;
    const attrName = getSinglePositionAttr(sortDef);
    if (!attrName) return false;
    setArtefactDataField(art, attrName, [x, y]);
    return true;
}

export function startDraftForSort(sortDef: SortDefinition): void {
    ui.inspectedArtefact = null;
    ui.equalityExtendTarget = null;
    ui.ruleFilterPicking = false;
    cancelMergeMode();
    cancelEqualityMerge();
    clearDraftStack();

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
    clearDraftStack();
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

export function finalizeDraftIfComplete(): Artefact | null {
    const draft = ui.draftArtefact;
    if (!draft) return null;
    if (!isDraftComplete(draft)) return null;
    const created = createDraftArtefact();
    if (created && !ui.draftArtefact) {
        selectArtefactToInspect(created);
    }
    return created;
}

export function pickDraftDependency(artefact: Artefact): void {
    const draft = ui.draftArtefact;
    const picking = ui.dependencyPickingFor;
    if (!draft || !picking) return;

    if (draft.sortName === 'Equality') {
        const sDef = sortStore.getSort(artefact.sortName);
        if (sDef?.chain || isChainPath(artefact)) {
            pushToast('error', `Equalities involving chain artefacts or chain paths are disallowed.`);
            return;
        }
        const existingItems = Object.values(draft.dependencies);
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
    const depSortDef = expectedSort ? sortStore.getSort(expectedSort) : undefined;

    // Chain dependencies are filled by selecting a path of content/chain elements.
    // If the user entered single-pick mode (e.g. via auto-advance), transparently
    // switch to path-picking so content-sort elements can be selected.
    if (depSortDef?.chain && ui.pathPickingFor !== picking) {
        startPathPicking(picking);
    }

    if (ui.pathPickingFor === picking) {
        if (!depSortDef?.chain) {
            pushToast('error', `Dependency '${picking}' is not a chain sort.`);
            return;
        }

        const isContent = artefact.sortName === depSortDef.chain.contentSortName;
        const isChain = artefact.sortName === depSortDef.name;
        if (!isContent && !isChain) {
            pushToast('error', `Path elements must be of content sort '${depSortDef.chain.contentSortName}' or chain sort '${depSortDef.name}', but selected '${artefact.sortName}'.`);
            return;
        }

        const currentSeq = [...ui.pathAccumulator];
        if (currentSeq.length > 0) {
            const last = currentSeq[currentSeq.length - 1];
            const lastEnd = pathElementEndpoints(last, depSortDef.chain).right;
            const nextStart = pathElementEndpoints(artefact, depSortDef.chain).left;
            if (lastEnd !== nextStart && !getDrawing().areEqual(lastEnd, nextStart, draft.layerId)) {
                pushToast('error', `Selected artefact does not connect to the previous element in the path.`);
                return;
            }
        }
        ui.pathAccumulator = [...currentSeq, artefact];
        return;
    }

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
        ui.draftArtefact = { ...draft, dependencies: { ...draft.dependencies, [picking]: artefact } };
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

export function startPathPicking(depKey: string): void {
    cancelMergeMode();
    ui.equalityExtendTarget = null;
    stopPositionPicker();
    ui.dependencyPickingFor = depKey;
    ui.pathPickingFor = depKey;
    ui.pathAccumulator = [];
}

export function clearPathPicking(): void {
    ui.pathAccumulator = [];
}

export function cancelPathPicking(): void {
    ui.pathPickingFor = null;
    ui.pathAccumulator = [];
    ui.dependencyPickingFor = null;
}

export function commitPathPicking(depKey: string): void {
    const draft = ui.draftArtefact;
    if (!draft) return;
    const sortDef = sortStore.getSort(draft.sortName);
    const expectedSort = sortDef?.dependencies[depKey];
    const depSortDef = expectedSort ? sortStore.getSort(expectedSort) : undefined;
    if (!depSortDef?.chain) return;

    if (ui.pathAccumulator.length === 0) {
        pushToast('error', 'Path cannot be empty.');
        return;
    }

    if (!isContiguousPath(ui.pathAccumulator, depSortDef.chain, (a, b) => a === b || getDrawing().areEqual(a, b, draft.layerId))) {
        pushToast('error', 'Path is not contiguous.');
        return;
    }

    const path = createChainPath(
        ui.pathAccumulator,
        depSortDef.chain,
        undefined,
        draft.layerId,
        true,
        (a, b) => a === b || getDrawing().areEqual(a, b, draft.layerId)
    );

    ui.draftArtefact = {
        ...draft,
        dependencies: {
            ...draft.dependencies,
            [depKey]: path
        }
    };

    ui.pathPickingFor = null;
    ui.pathAccumulator = [];
    ui.dependencyPickingFor = findNextUnfilledDependency(ui.draftArtefact as DraftArtefact);
    autoSelectLayerFromDependencies();
}

export function clearDraftDependency(depKey: string): void {
    const draft = ui.draftArtefact;
    if (!draft) return;
    const nextDeps = { ...draft.dependencies };
    delete nextDeps[depKey];
    ui.draftArtefact = { ...draft, dependencies: nextDeps };
    if (ui.pathPickingFor === depKey) {
        ui.pathAccumulator = [];
    }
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

export function resetInteractionState(): void {
    ui.inspectedArtefact = null;
    ui.ruleFilterPicking = false;
    ui.ruleFilterArtefacts.clear();
    ui.focusedLayerId = null;
    getDrawing().setFocusedLayer(null);
    ui.draftArtefact = null;
    clearDraftStack();
    ui.dependencyPickingFor = null;
    ui.pathPickingFor = null;
    ui.pathAccumulator = [];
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

export function onArtefactHover(art: Artefact | null): void {
    if (ui.mergeMode) {
        ui.mergeHoverArtefact = art;
    } else {
        ui.menuHoverArtefact = art;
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
