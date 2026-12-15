import {
    type Artefact,
    type DataAttributeValue
} from '../../../index.svelte.ts';
import {
    drawingExportNames,
    fieldNameSnapshot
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
import { cancelEqualityMerge } from './merge.ts';
import { equalityChildren, getArtefactLabel } from './helpers.ts';
import { isRuleFilterableArtefact } from './ruleFilter.ts';

export function selectArtefactToInspect(art: Artefact): void {
    const nowInspected = ui.inspectedArtefact !== art;
    ui.inspectedArtefact = nowInspected ? art : null;
    if (nowInspected) {
        ui.draftArtefact = null;
        ui.draftStack = [];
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
