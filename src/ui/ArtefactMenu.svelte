<script lang="ts">
    import { SvelteMap, SvelteSet } from 'svelte/reactivity';
    import type { Artefact, SortDefinition } from '../index.svelte.ts';
    import {
        buildGlobalEqualityAdjacency,
        getDraftDependencyEquationViolations,
        isPathPickCandidateCompatible
    } from '../core/drawing/validation.ts';
    import {
        sortStore,
        drawingStore,
        getDrawing,
        allArtefacts,
        ui,
        equalityChildren,
        sortFilterMatches,
        isSortConstructible,
        selectedStructureSortNames,
        displaySortName
    } from './store.svelte.ts';
    import { startDraftForSort, setArtefactsVisibility, createSortFromRootLayer } from './store.svelte.ts';
    import ArtefactNode from './ArtefactNode.svelte';

    let structureSorts = $derived(selectedStructureSortNames());
    let sortDefs: SortDefinition[] = $derived(
        sortStore.getAllSorts().filter(sortDef => {
            if (sortDef.name === 'Equality') return true;
            if (structureSorts) {
                return structureSorts.has(sortDef.name);
            }
            return true;
        })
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
    let pathPickingVisibleSorts: Set<string> = $derived.by(() => {
        const picking = ui.pathPickingFor;
        if (!picking || picking !== ui.dependencyPickingFor) return new SvelteSet();
        const draft = ui.draftArtefact;
        if (!draft || draft.sortName === 'Equality') return new SvelteSet();
        const expectedSort = sortStore.getSort(draft.sortName)?.dependencies[picking];
        if (!expectedSort) return new SvelteSet();
        const depSortDef = sortStore.getSort(expectedSort);
        if (!depSortDef?.chain) return new SvelteSet();
        return new SvelteSet([expectedSort, depSortDef.chain.contentSortName]);
    });
    let pathPickingHint: string | null = $derived.by(() => {
        if (pathPickingVisibleSorts.size === 0) return null;
        const picking = ui.pathPickingFor;
        if (!picking || !ui.draftArtefact) return null;
        const expectedSort = sortStore.getSort(ui.draftArtefact.sortName)?.dependencies[picking];
        const depSortDef = expectedSort ? sortStore.getSort(expectedSort) : undefined;
        const content = depSortDef?.chain?.contentSortName;
        if (!content) return null;
        return `Pick ${displaySortName(content)} artefacts to build the path.`;
    });

    const pathPickMeta = $derived.by(() => {
        const picking = ui.pathPickingFor;
        if (!picking || picking !== ui.dependencyPickingFor) return undefined;
        const draft = ui.draftArtefact;
        if (!draft || draft.sortName === 'Equality') return undefined;
        const expectedSort = sortStore.getSort(draft.sortName)?.dependencies[picking];
        return sortStore.getSort(expectedSort ?? '')?.chain;
    });
    const pathPickActive = $derived(!!pathPickMeta);

    const pathAdjacency = $derived.by(() => {
        if (!pathPickActive) return null;
        // Depend on artefacts/layers so this recomputes when equalities change.
        getDrawing().getAllLayers();
        getDrawing().getArtefacts();
        return buildGlobalEqualityAdjacency(getDrawing());
    });

    function isPathCompatible(art: Artefact): boolean {
        if (!pathPickMeta) return true;
        if (art.sortName !== pathPickMeta.contentSortName && art.sortName !== pathPickMeta.chainSortName) {
            return true;
        }
        return isPathPickCandidateCompatible(getDrawing(), pathPickMeta, ui.pathAccumulator, art, {
            adjacency: pathAdjacency ?? undefined
        });
    }

    const noCompatiblePathElements = $derived.by(() => {
        if (!pathPickActive || ui.pathAccumulator.length === 0) return false;
        const candidates = [...pathPickingVisibleSorts]
            .flatMap(name => grouped[name] ?? [])
            .filter(a => !focusedId || a.layerId === focusedId);
        if (candidates.length === 0) return false;
        return !candidates.some(isPathCompatible);
    });

    const equationPickActive = $derived.by(() => {
        const picking = ui.dependencyPickingFor;
        const draft = ui.draftArtefact;
        if (!picking || !draft || draft.sortName === 'Equality') return false;
        if (ui.pathPickingFor === picking) return false;
        const sortDef = sortStore.getSort(draft.sortName);
        const expectedSort = picking ? sortDef?.dependencies[picking] : undefined;
        const depSortDef = expectedSort ? sortStore.getSort(expectedSort) : undefined;
        if (depSortDef?.chain) return false; // path elements selected; equation applies on commit
        return !!expectedSort;
    });

    const equationAdjacency = $derived.by(() => {
        if (!equationPickActive) return null;
        // Depend on artefacts/layers so this recomputes when equalities change.
        getDrawing().getAllLayers();
        getDrawing().getArtefacts();
        return buildGlobalEqualityAdjacency(getDrawing());
    });

    function isEquationCompatible(art: Artefact): boolean {
        const picking = ui.dependencyPickingFor;
        const draft = ui.draftArtefact;
        if (!picking || !draft || draft.sortName === 'Equality') return true;
        if (ui.pathPickingFor === picking) return true; // path picking has its own contiguity rules
        const sortDef = sortStore.getSort(draft.sortName);
        const expectedSort = sortDef?.dependencies[picking];
        if (!expectedSort || art.sortName !== expectedSort) return true;
        return getDraftDependencyEquationViolations(getDrawing(), draft.sortName, draft.dependencies, picking, art, {
            adjacency: equationAdjacency ?? undefined
        }).length === 0;
    }

    const noCompatibleEquationCandidates = $derived.by(() => {
        if (!equationPickActive || !expectedSortFilter || !ui.draftArtefact || !ui.dependencyPickingFor) return false;
        const candidates = (grouped[expectedSortFilter] ?? []).filter(a => !focusedId || a.layerId === focusedId);
        if (candidates.length === 0) return false;
        return !candidates.some(isEquationCompatible);
    });

    function isSortVisible(sortDef: SortDefinition): boolean {
        if (pathPickingVisibleSorts.has(sortDef.name)) return true;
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
        ownSorts: SortDefinition[];
        substructures: SubstructureSortGroup[];
    }

    // Top-level sorts (not part of any substructure of the current view)
    let topLevelSorts: SortDefinition[] = $derived.by(() => {
        const curStructure = ui.selectedStructure;
        let list: SortDefinition[];
        if (curStructure) {
            list = sortDefs.filter(s => s.name === 'Equality' || (!s.substructureOf && s.structure === curStructure));
        } else {
            list = sortDefs.filter(s => s.name === 'Equality' || (!s.substructureOf && !s.structure));
        }
        const seen = new SvelteSet<string>();
        const deduped: SortDefinition[] = [];
        for (const s of list) {
            const key = s.localName ?? s.name;
            if (!seen.has(key)) {
                seen.add(key);
                deduped.push(s);
            }
        }
        return deduped;
    });

    // In-structure substructure groups (when ui.selectedStructure is set)
    let inStructureGroups: SubstructureSortGroup[] = $derived.by(() => {
        const curStructure = ui.selectedStructure;
        if (!curStructure) return [];
        const map = new SvelteMap<string, SortDefinition[]>();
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
        const activeStructures = new SvelteSet(drawingStore.getStructures().map(st => st.name));
        const structMap = new SvelteMap<string, { ownSorts: SortDefinition[]; subMap: SvelteMap<string, SortDefinition[]> }>();
        for (const s of sortDefs) {
            if (s.name === 'Equality') continue;
            const structName = s.structure ?? (s.substructureOf ? s.substructureOf.structure : null);
            if (!structName || !activeStructures.has(structName)) continue;

            let group = structMap.get(structName);
            if (!group) {
                group = { ownSorts: [], subMap: new SvelteMap() };
                structMap.set(structName, group);
            }
            if (s.substructureOf) {
                const sub = s.substructureOf.substructure;
                let list = group.subMap.get(sub);
                if (!list) {
                    list = [];
                    group.subMap.set(sub, list);
                }
                list.push(s);
            } else {
                group.ownSorts.push(s);
            }
        }
        return Array.from(structMap.entries()).map(([name, group]) => ({
            name,
            ownSorts: group.ownSorts,
            substructures: Array.from(group.subMap.entries()).map(([subName, sorts]) => ({ name: subName, sorts }))
        }));
    });
</script>

{#snippet sortSection(sortDef: SortDefinition, conciseLabel: string, fullTitle: string)}
    {#if isSortVisible(sortDef)}
        {@const artefacts = grouped[sortDef.name] || []}
        {@const topLevelArtefacts = focusedId
            ? artefacts.filter(a => a.layerId === focusedId)
            : artefacts}
        {@const pathFiltered = pathPickActive && pathPickingVisibleSorts.has(sortDef.name)
            ? topLevelArtefacts.filter(isPathCompatible)
            : topLevelArtefacts}
        {@const eqFiltered = (equationPickActive && expectedSortFilter === sortDef.name)
            ? pathFiltered.filter(isEquationCompatible)
            : pathFiltered}
        {@const shownArtefacts = equalityExtend && sortDef.name === 'Equality'
            ? artefacts.filter(a => a === equalityExtend)
            : eqFiltered}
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
        {#each shownArtefacts as art (art.id)}
            <ArtefactNode artefact={art} rootNode />
        {/each}
    {/if}
{/snippet}

<div class="sort-filter">
    <div class="sort-filter-top">
        <label for="artefact-sort-filter-input">Sort filter</label>
        <button
            class="layer-btn new-sort-from-root-btn"
            title="Create a new sort from top-level artefacts in the root layer"
            aria-label="New sort from root layer"
            disabled={!ui.selectedStructure}
            onclick={createSortFromRootLayer}
        >+ sort from root</button>
    </div>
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
    {#if pathPickingHint}
        <div class="path-picking-hint">{pathPickingHint}</div>
    {/if}
    {#if noCompatibleEquationCandidates && expectedSortFilter}
        <div class="path-picking-hint equation-picking-hint">No compatible '{displaySortName(expectedSortFilter)}' artefacts (sort equations).</div>
    {/if}
    {#if noCompatiblePathElements}
        <div class="path-picking-hint">No compatible path elements (must connect to the previous endpoint).</div>
    {/if}
</div>

<style>
    .sort-filter-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 4px;
    }
    .new-sort-from-root-btn {
        font-size: 0.72rem;
        padding: 2px 6px;
        white-space: nowrap;
    }
    .path-picking-hint {
        margin-top: 6px;
        font-size: 0.78rem;
        color: #8e5a00;
        background: #fff8e6;
        border: 1px solid #f0d98a;
        border-radius: 4px;
        padding: 4px 6px;
    }
</style>

<!-- Top-level / un-remapped sorts -->
{#each topLevelSorts as sortDef (sortDef.name)}
    {@render sortSection(sortDef, sortDef.localName ?? sortDef.name, displaySortName(sortDef.name))}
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
    {@const visibleInStruct = structGroup.ownSorts.some(isSortVisible) || structGroup.substructures.some(sub => sub.sorts.some(isSortVisible))}
    {#if visibleInStruct}
        <details open class="structure-group">
            <summary class="structure-group-title">{structGroup.name}</summary>
            <div class="structure-group-content">
                {#each structGroup.ownSorts as sortDef (sortDef.name)}
                    {@render sortSection(sortDef, sortDef.localName ?? sortDef.name, displaySortName(sortDef.name))}
                {/each}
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
