<script lang="ts">
    import type { Artefact } from '../index.svelte.ts';
    import { sortHasDrawingImplementation } from '../core/sorts';
    import {
        allArtefacts,
        displaySortName,
        getArtefactLabel,
        getDrawing,
        onArtefactNodeClick,
        sortStore,
        ui
    } from './store.svelte.ts';

    interface CanvasHeaderGroup {
        sortName: string;
        label: string;
        artefacts: Artefact[];
    }

    let hovered = $state<Artefact | null>(null);

    // Sorts without a drawing implementation still exist as artefacts but have
    // no geometry of their own, so they are listed here instead of on the canvas.
    let groups = $derived.by((): CanvasHeaderGroup[] => {
        const bySort: Record<string, Artefact[]> = {};
        for (const art of allArtefacts()) {
            const list = bySort[art.sortName];
            if (list) {
                list.push(art);
            } else {
                bySort[art.sortName] = [art];
            }
        }

        const result: CanvasHeaderGroup[] = [];
        for (const sortDef of sortStore.getAllSorts()) {
            if (sortHasDrawingImplementation(sortDef, (name) => sortStore.getSort(name))) continue;
            const artefacts = bySort[sortDef.name];
            if (!artefacts || artefacts.length === 0) continue;
            result.push({
                sortName: sortDef.name,
                label: displaySortName(sortDef.name),
                artefacts
            });
        }
        return result;
    });

    function layerColor(art: Artefact): string {
        return getDrawing().getLayer(art.layerId)?.color ?? '#3498db';
    }

    function highlight(art: Artefact): void {
        hovered = art;
        ui.menuHoverArtefact = art;
    }

    function clearHighlight(art: Artefact): void {
        if (hovered === art) hovered = null;
        if (ui.menuHoverArtefact === art) ui.menuHoverArtefact = null;
    }

    // The hovered artefact can disappear from the drawing (deletion, undo, a
    // drawing switch) while the pointer or focus still points at its bullet.
    // Track that separately, then drop the stale hover in an effect.
    const hoverStale = $derived.by(() => {
        const art = hovered;
        if (!art) return false;
        for (const candidate of allArtefacts()) {
            if (candidate === art) return false;
        }
        return true;
    });

    $effect(() => {
        if (!hoverStale) return;
        hovered = null;
        ui.menuHoverArtefact = null;
    });
</script>

{#if groups.length > 0}
    <div class="canvas-header-box" aria-label="Artefacts without a drawing implementation">
        {#each groups as group (group.sortName)}
            <div class="canvas-header-category">
                <span class="canvas-header-sort" title={group.sortName}>{group.label}</span>
                <span class="canvas-header-bullets">
                    {#each group.artefacts as art (art.id)}
                        <button
                            type="button"
                            class="canvas-header-bullet"
                            style:background-color={layerColor(art)}
                            title={`${getArtefactLabel(art)} — hover to highlight its dependencies`}
                            aria-label={`Highlight dependencies of ${getArtefactLabel(art)}`}
                            onmouseenter={() => highlight(art)}
                            onmouseleave={() => clearHighlight(art)}
                            onfocus={() => highlight(art)}
                            onblur={() => clearHighlight(art)}
                            onclick={() => onArtefactNodeClick(art)}
                        ></button>
                    {/each}
                </span>
            </div>
        {/each}
    </div>
{/if}
