<script lang="ts">
    import type { Artefact, SortDefinition } from '../index.svelte.ts';
    import {
        sortStore,
        getDrawing,
        allArtefacts,
        ui,
        equalityChildren,
        sortFilterMatches,
        isSortConstructible,
        selectedStructureSortNames,
        displaySortName
    } from './store.svelte.ts';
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

    function isSortVisible(sortDef: SortDefinition): boolean {
        if (expectedSortFilter && sortDef.name === expectedSortFilter) return true;
        if (extendSortFilter && (sortDef.name === extendSortFilter || sortDef.name === 'Equality')) return true;
        if (expectedSortFilter || extendSortFilter) return false;
        const artefacts = grouped[sortDef.name] ?? [];
        const matchesName = sortFilterMatches(sortDef.name, ui.artefactSortFilter, artefacts.length > 0)
            || sortFilterMatches(displaySortName(sortDef.name), ui.artefactSortFilter, artefacts.length > 0);
        if (!matchesName) return false;
        if (ui.constructibleSortsOnly && !isSortConstructible(sortDef, presentSorts)) return false;
        return true;
    }

    interface SubstructureSortGroup {
        name: string;
        sorts: SortDefinition[];
    }

    interface StructureSortGroup {
        name: string;
        substructures: SubstructureSortGroup[];
    }

    // Top-level sorts (not part of any substructure of the current view)
    let topLevelSorts: SortDefinition[] = $derived.by(() => {
        const curStructure = ui.selectedStructure;
        if (curStructure) {
            return sortDefs.filter(s => !s.substructureOf || s.substructureOf.structure !== curStructure);
        }
        return sortDefs.filter(s => !s.substructureOf);
    });

    // In-structure substructure groups (when ui.selectedStructure is set)
    let inStructureGroups: SubstructureSortGroup[] = $derived.by(() => {
        const curStructure = ui.selectedStructure;
        if (!curStructure) return [];
        const map = new Map<string, SortDefinition[]>();
        for (const s of sortDefs) {
            if (s.substructureOf && s.substructureOf.structure === curStructure) {
                const sub = s.substructureOf.substructure;
                let list = map.get(sub);
                if (!list) {
                    list = [];
                    map.set(sub, list);
                }
                list.push(s);
            }
        }
        return Array.from(map.entries()).map(([name, sorts]) => ({ name, sorts }));
    });

    // Global structure groups (when ui.selectedStructure is null)
    let globalStructureGroups: StructureSortGroup[] = $derived.by(() => {
        if (ui.selectedStructure) return [];
        const structMap = new Map<string, Map<string, SortDefinition[]>>();
        for (const s of sortDefs) {
            if (s.substructureOf) {
                const { structure, substructure } = s.substructureOf;
                let subMap = structMap.get(structure);
                if (!subMap) {
                    subMap = new Map();
                    structMap.set(structure, subMap);
                }
                let list = subMap.get(substructure);
                if (!list) {
                    list = [];
                    subMap.set(substructure, list);
                }
                list.push(s);
            }
        }
        return Array.from(structMap.entries()).map(([name, subMap]) => ({
            name,
            substructures: Array.from(subMap.entries()).map(([subName, sorts]) => ({ name: subName, sorts }))
        }));
    });
</script>

{#snippet sortSection(sortDef: SortDefinition, conciseLabel: string, fullTitle: string)}
    {#if isSortVisible(sortDef)}
        {@const artefacts = grouped[sortDef.name] || []}
        {@const topLevelArtefacts = focusedId
            ? artefacts.filter(a => a.layerId === focusedId)
            : artefacts}
        {@const shownArtefacts = equalityExtend && sortDef.name === 'Equality'
            ? artefacts.filter(a => a === equalityExtend)
            : topLevelArtefacts}
        {@const allHidden = shownArtefacts.length > 0 && shownArtefacts.every(a => !a.visible)}
        <h3 title={fullTitle}>
            <span>{conciseLabel} ({shownArtefacts.length})</span>
            <span class="sort-header-actions">
                <button
                    class="layer-btn hide-btn {allHidden ? 'active' : ''}"
                    title={allHidden ? `Show all ${fullTitle} artefacts` : `Hide all ${fullTitle} artefacts`}
                    aria-label={allHidden ? `Show all ${fullTitle} artefacts` : `Hide all ${fullTitle} artefacts`}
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
                <button class="add-sort-btn" title={`Add new ${fullTitle}`} onclick={() => startDraftForSort(sortDef)}>+</button>
            </span>
        </h3>
        {#each shownArtefacts as art}
            <ArtefactNode artefact={art} rootNode />
        {/each}
    {/if}
{/snippet}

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

<!-- Top-level / un-remapped sorts -->
{#each topLevelSorts as sortDef (sortDef.name)}
    {@render sortSection(sortDef, sortDef.name, displaySortName(sortDef.name))}
{/each}

<!-- Inside a selected structure: substructure groups -->
{#each inStructureGroups as group (group.name)}
    {#if group.sorts.some(isSortVisible)}
        <details open class="substructure-group">
            <summary class="substructure-group-title">{group.name}</summary>
            <div class="substructure-group-content">
                {#each group.sorts as sortDef (sortDef.name)}
                    {@render sortSection(sortDef, sortDef.substructureOf ? sortDef.substructureOf.source : sortDef.name, displaySortName(sortDef.name))}
                {/each}
            </div>
        </details>
    {/if}
{/each}

<!-- Outside any structure: nested structure & substructure groups -->
{#each globalStructureGroups as structGroup (structGroup.name)}
    {@const visibleInStruct = structGroup.substructures.some(sub => sub.sorts.some(isSortVisible))}
    {#if visibleInStruct}
        <details open class="structure-group">
            <summary class="structure-group-title">{structGroup.name}</summary>
            <div class="structure-group-content">
                {#each structGroup.substructures as sub (sub.name)}
                    {#if sub.sorts.some(isSortVisible)}
                        <details open class="substructure-group">
                            <summary class="substructure-group-title">{sub.name}</summary>
                            <div class="substructure-group-content">
                                {#each sub.sorts as sortDef (sortDef.name)}
                                    {@render sortSection(sortDef, sortDef.substructureOf ? sortDef.substructureOf.source : sortDef.name, displaySortName(sortDef.name))}
                                {/each}
                            </div>
                        </details>
                    {/if}
                {/each}
            </div>
        </details>
    {/if}
{/each}
