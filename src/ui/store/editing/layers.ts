import {
    ui,
    getDrawing,
    pushToast
} from '../state.svelte.ts';
import { withProofUndo } from '../proofUndo.svelte.ts';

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
