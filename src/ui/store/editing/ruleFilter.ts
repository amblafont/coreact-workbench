import {
    type Artefact
} from '../../../index.svelte.ts';
import {
    ui,
    getDrawing,
    pushToast
} from '../state.svelte.ts';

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
