<script lang="ts">
    import type { Artefact, SortDefinition } from '../index.svelte.ts';
    import { sortStore, getDrawing, allArtefacts, ui, equalityChildren, sortFilterMatches, isSortConstructible, selectedStructureSortNames } from './store.svelte.ts';
    import { startDraftForSort, setArtefactsVisibility } from './store.svelte.ts';
    import ArtefactNode from './ArtefactNode.svelte';

    let structureSorts = $derived(selectedStructureSortNames());
    let sortDefs: SortDefinition[] = $derived(
        sortStore.getAllSorts().filter(sortDef => !structureSorts || structureSorts.has(sortDef.name))
    );
    let grouped: Record<string, Artefact[]> = $derived(allArtefacts().reduce((acc, artefact) => {
        if (!acc[artefact.sortName]) acc[artefact.sortName] = [];
        acc[artefact.sortName].push(artefact);
        return acc;
    }, {} as Record<string, Artefact[]>));
    let presentSorts = $derived(new Set(
        Object.entries(grouped).filter(([, artefacts]) => artefacts.length > 0).map(([name]) => name)
    ));
    let focusedId: string | null = $derived(getDrawing().getFocusedLayerId());
    let expectedSortFilter: string | null = $derived(
        ui.dependencyPickingFor && ui.draftArtefact && ui.draftArtefact.sortName !== 'Equality'
            ? sortStore.getSort(ui.draftArtefact.sortName)?.dependencies[ui.dependencyPickingFor] ?? null
            : null
    );
    let equalityExtend = $derived(ui.equalityExtendTarget);
    let extendSortFilter: string | null = $derived(
        equalityExtend ? (equalityChildren(equalityExtend)[0]?.sortName ?? null) : null
    );

    // Picking a dependency or extending an equality already restricts the
    // visible sorts; the panel filters do not apply in those modes so they can
    // never hide the sort that must be picked.
    function isSortVisible(sortDef: SortDefinition): boolean {
        if (expectedSortFilter && sortDef.name === expectedSortFilter) return true;
        if (extendSortFilter && (sortDef.name === extendSortFilter || sortDef.name === 'Equality')) return true;
        if (expectedSortFilter || extendSortFilter) return false;
        const artefacts = grouped[sortDef.name] ?? [];
        if (!sortFilterMatches(sortDef.name, ui.artefactSortFilter, artefacts.length > 0)) return false;
        if (ui.constructibleSortsOnly && !isSortConstructible(sortDef, presentSorts)) return false;
        return true;
    }
</script>

<div class="sort-filter">
    <label for="artefact-sort-filter-input">Sort filter</label>
    <input
        id="artefact-sort-filter-input"
        type="text"
        bind:value={ui.artefactSortFilter}
        placeholder="* for all"
    />
    <div class="sort-filter-hint">Empty: sorts in this drawing</div>
    <label
        class="sort-filter-checkbox"
        title="Only show sorts whose dependencies already have an artefact in this drawing"
    >
        <input type="checkbox" bind:checked={ui.constructibleSortsOnly} />
        Constructible only
    </label>
</div>

{#each sortDefs as sortDef (sortDef.name)}
    {#if isSortVisible(sortDef)}
        {@const artefacts = grouped[sortDef.name] || []}
        {@const topLevelArtefacts = focusedId
            ? artefacts.filter(a => a.layerId === focusedId)
            : artefacts}
        {@const shownArtefacts = equalityExtend && sortDef.name === 'Equality'
            ? artefacts.filter(a => a === equalityExtend)
            : topLevelArtefacts}
        {@const allHidden = shownArtefacts.length > 0 && shownArtefacts.every(a => !a.visible)}
        <h3>
            <span>{sortDef.name} ({shownArtefacts.length})</span>
            <span class="sort-header-actions">
                <button
                    class="layer-btn hide-btn {allHidden ? 'active' : ''}"
                    title={allHidden ? `Show all ${sortDef.name} artefacts` : `Hide all ${sortDef.name} artefacts`}
                    aria-label={allHidden ? `Show all ${sortDef.name} artefacts` : `Hide all ${sortDef.name} artefacts`}
                    disabled={shownArtefacts.length === 0}
                    onclick={() => setArtefactsVisibility(shownArtefacts, allHidden)}
                >
                    <svg class="eye-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                        <path
                            d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linejoin="round"
                        />
                        <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2" />
                        {#if allHidden}
                            <line
                                x1="2"
                                y1="2"
                                x2="22"
                                y2="22"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                            />
                        {/if}
                    </svg>
                </button>
                <button class="add-sort-btn" title={`Add new ${sortDef.name}`} onclick={() => startDraftForSort(sortDef)}>+</button>
            </span>
        </h3>
        {#each shownArtefacts as art}
            <ArtefactNode artefact={art} rootNode />
        {/each}
    {/if}
{/each}
