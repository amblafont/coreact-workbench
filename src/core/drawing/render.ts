import type { D3Context } from '../../types';
import type { Drawing } from '../drawing.svelte.ts';

/**
 * Render the drawing into a D3 context. Extracted from `Drawing.draw`; the
 * drawing supplies its ordered layers, artefacts, visibility and reverse
 * dependency info through its public API.
 */
export function draw(drawing: Drawing, context: D3Context): void {
    // 1. Initialize context for all defined sorts (e.g., for SVG defs/markers)
    for (const sortDef of drawing.sortStore.getAllSorts()) {
        if (sortDef.initContext) {
            sortDef.initContext(context);
        }
    }

    // 2. Build reverse-dependency info: one boolean field per parent sort
    const reverseInfo = drawing.buildReverseDependencyInfo();

    // 3. Draw layers in topological order
    const orderedLayers = drawing.getLayersTopological();
    const focusedLayerId = drawing.getFocusedLayerId();
    for (const layer of orderedLayers) {
        const layerGroup = context.append("g")
            .attr("class", "layer-group")
            .attr("data-layer-id", layer.id);

        if (!drawing.isLayerVisible(layer.id)) {
            layerGroup.attr("display", "none");
        }

        // Draw artefacts belonging to this layer
        const layerArtefacts = drawing.getArtefacts().filter(a => a.layerId === layer.id);
        const isLayerVisible = (layerId: string) => drawing.isLayerVisible(layerId);
        for (const artefact of layerArtefacts) {
            if (!artefact.visible) continue;
            const sortDef = drawing.sortStore.getSort(artefact.sortName);
            artefact.draw(layerGroup, isLayerVisible, reverseInfo, sortDef, (n) => drawing.sortStore.getSort(n));
            if (focusedLayerId !== null) {
                const focused = artefact.layerId === focusedLayerId;
                if (artefact.svgElement && artefact.svgElement.attr) {
                    artefact.svgElement.attr("opacity", focused ? 1.0 : 0.5);
                }
            }
        }

        // Apply partial layer color if colorEnabled
        if (layer.colorEnabled && layer.color) {
            layerGroup.classed("layer-colored", true);
            layerGroup.selectAll("line, path").attr("stroke", layer.color);
            layerGroup.selectAll("circle").attr("stroke", layer.color).attr("fill", layer.color);
        }
    }
}
