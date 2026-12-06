<script lang="ts">
    import type { Artefact } from '../index.svelte.ts';
    import { getDrawing, ui } from './store.svelte.ts';
    import {
        getArtefactLabel,
        equalityChildren,
        mergeBaseOpacityFor,
        isProvablyEqualCandidate,
        onArtefactNodeClick,
        removeArtefactNode,
        duplicateArtefactNode,
        startMergeMode,
        moveArtefactUp,
        moveArtefactDown,
        canMoveArtefactUp,
        canMoveArtefactDown,
        toggleEqualityExtend,
        startEqualityMerge,
        cancelEqualityMerge,
        toggleEqualityMergeChild,
        setEqualityMergeSurvivor,
        performEqualityMerge,
        equalityMergeValidation,
        toggleArtefactVisibility
    } from './store.svelte.ts';
    import ArtefactNode from './ArtefactNode.svelte';

    let {
        artefact,
        dependencyKey = null,
        parentArtefact = null,
        rootNode = false
    }: {
        artefact: Artefact;
        dependencyKey?: string | null;
        parentArtefact?: Artefact | null;
        rootNode?: boolean;
    } = $props();

    let expanded = $state(false);

    let children = $derived(equalityChildren(artefact));
    let baseLabel = $derived(getArtefactLabel(artefact));
    let equalitySuffix = $derived(artefact.sortName === 'Equality' && children.length > 0 ? ` [${children[0].sortName}]` : '');
    let prefix = $derived(dependencyKey ? `${dependencyKey}: ` : '');
    let layerObj = $derived(getDrawing().getLayer(artefact.layerId));
    let isLayerVis = $derived(layerObj ? getDrawing().isLayerVisible(layerObj.id) : true);
    let layerBadgeText = $derived(layerObj ? layerObj.name + (isLayerVis ? '' : ' (hidden)') : artefact.layerId);
    let isEffectivelyVisible = $derived(artefact.visible && isLayerVis);
    let provablyEqualCandidate = $derived(isProvablyEqualCandidate(artefact));
    let inspectedNode = $derived(
        ui.inspectedArtefact === artefact
        || (ui.mergeMode && (ui.mergeFirstArtefact === artefact || ui.mergeSecondArtefact === artefact))
    );

    let depEntries = $derived(Object.entries(artefact.dependencies) as [string, Artefact][]);
    let picking = $derived(!!ui.dependencyPickingFor || ui.ruleFilterPicking);
    let canUp = $derived(rootNode && !picking && canMoveArtefactUp(artefact));
    let canDown = $derived(rootNode && !picking && canMoveArtefactDown(artefact));
    let extendMode = $derived(ui.equalityExtendTarget !== null);
    let isEqualityExtendTarget = $derived(ui.equalityExtendTarget === artefact);
    let ruleFilterSelected = $derived(ui.ruleFilterArtefacts.has(artefact));
    let equalityMergeActive = $derived(ui.equalityMergeTarget === artefact);
    let equalityMergeChildren = $derived(artefact.sortName === 'Equality' ? equalityChildren(artefact) : []);
    let equalityMergeState = $derived(equalityMergeActive ? equalityMergeValidation(artefact) : null);

    let nodeOpacity = $derived.by(() => {
        if (ui.mergeMode) {
            const hoveredSet = ui.mergeHoverArtefact ? ui.mergeHoverArtefact.getSelfAndDependencies() : null;
            if (hoveredSet && hoveredSet.has(artefact)) {
                return 1;
            } else if (hoveredSet) {
                return 0.5;
            } else {
                return mergeBaseOpacityFor(artefact);
            }
        } else {
            const target = ui.menuHoverArtefact ?? ui.inspectedArtefact;
            if (target) {
                return target.getSelfAndDependencies().has(artefact) ? 1 : 0.5;
            } else {
                return 1;
            }
        }
    });

    function onHeaderMouseEnter(): void {
        if (ui.mergeMode) {
            ui.mergeHoverArtefact = artefact;
        } else {
            ui.menuHoverArtefact = artefact;
        }
    }

    function onHeaderMouseLeave(): void {
        if (ui.mergeMode) {
            ui.mergeHoverArtefact = null;
        } else {
            ui.menuHoverArtefact = null;
        }
    }

    function onHeaderClick(): void {
        onArtefactNodeClick(artefact);
    }

    function onRemove(): void {
        removeArtefactNode(artefact, parentArtefact);
    }

    function onDuplicate(): void {
        duplicateArtefactNode(artefact);
    }

    function onMerge(): void {
        startMergeMode(artefact);
    }

    function onEqualityMerge(): void {
        startEqualityMerge(artefact);
    }

    function mergeButtonTitle(): string {
        return artefact.sortName === 'Equality'
            ? 'Merge equalised artefacts'
            : 'Merge with another artefact';
    }

    function onMergeButton(): void {
        if (artefact.sortName === 'Equality') {
            onEqualityMerge();
        } else {
            onMerge();
        }
    }
</script>

<div
    class="tree-node {provablyEqualCandidate ? 'provably-equal' : ''} {inspectedNode ? 'inspected' : ''} {ruleFilterSelected ? 'rule-filter-selected' : ''} {!isEffectivelyVisible ? 'artefact-hidden' : ''}"
    class:expanded={expanded}
    class:root-node={rootNode}
    style="opacity: {nodeOpacity};"
>
    <div
        class="node-header"
        role="button"
        tabindex="0"
        onmouseenter={onHeaderMouseEnter}
        onmouseleave={onHeaderMouseLeave}
    >
        <span
            class="toggle-icon"
            role="button"
            tabindex="0"
            aria-label={expanded ? 'Collapse children' : 'Expand children'}
            onclick={(e) => {
                e.stopPropagation();
                expanded = !expanded;
            }}
            onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    expanded = !expanded;
                }
            }}
        ></span>
        <span
            class="node-label"
            role="button"
            tabindex="0"
            onclick={(e) => {
                e.stopPropagation();
                onHeaderClick();
            }}
            onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    onHeaderClick();
                }
            }}
        >{prefix}{baseLabel}{equalitySuffix}</span>
        {#if artefact.sortName === 'Equality' || layerBadgeText}
            <span class="layer-badge" style={!isLayerVis ? 'background-color: #f5b7b1; color: #78281f;' : ''}>
                {layerBadgeText}
            </span>
        {/if}
        {#if provablyEqualCandidate}
            <span class="eq-badge" title="Provably equal (via equality artefacts)">≡</span>
        {/if}
        {#if rootNode && !picking && !extendMode}
            <span
                class="move-btn"
                class:disabled={!canUp}
                role="button"
                tabindex="0"
                title="Move up"
                aria-label="Move artefact up"
                onclick={(e) => {
                    e.stopPropagation();
                    if (canUp) moveArtefactUp(artefact);
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (canUp) moveArtefactUp(artefact);
                    }
                }}
            >↑</span>
            <span
                class="move-btn"
                class:disabled={!canDown}
                role="button"
                tabindex="0"
                title="Move down"
                aria-label="Move artefact down"
                onclick={(e) => {
                    e.stopPropagation();
                    if (canDown) moveArtefactDown(artefact);
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (canDown) moveArtefactDown(artefact);
                    }
                }}
            >↓</span>
        {/if}
        {#if rootNode && !picking && artefact.sortName !== 'Equality' && !extendMode}
            <span
                class="move-btn"
                role="button"
                tabindex="0"
                title="Duplicate artefact"
                aria-label="Duplicate artefact"
                onclick={(e) => {
                    e.stopPropagation();
                    onDuplicate();
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        onDuplicate();
                    }
                }}
            >⧉</span>
        {/if}
        {#if rootNode && !picking && !ui.mergeMode && !extendMode && !equalityMergeActive}
            <span
                class="move-btn"
                role="button"
                tabindex="0"
                title={mergeButtonTitle()}
                aria-label={mergeButtonTitle()}
                onclick={(e) => {
                    e.stopPropagation();
                    onMergeButton();
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        onMergeButton();
                    }
                }}
            >⨝</span>
        {/if}
        {#if rootNode && !picking && !ui.mergeMode && !equalityMergeActive && artefact.sortName === 'Equality'}
            <span
                class="move-btn eq-extend-btn"
                class:active={isEqualityExtendTarget}
                role="button"
                tabindex="0"
                title={isEqualityExtendTarget ? 'Stop picking artefacts for this equality' : 'Add an artefact to this equality (pick in tree)'}
                aria-label={isEqualityExtendTarget ? 'Stop extending equality' : 'Extend equality with a new artefact'}
                onclick={(e) => {
                    e.stopPropagation();
                    toggleEqualityExtend(artefact);
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        toggleEqualityExtend(artefact);
                    }
                }}
            >⊕</span>
        {/if}
        {#if !picking && !extendMode}
            <button
                class="layer-btn hide-btn {!artefact.visible ? 'active' : ''}"
                title={artefact.visible
                    ? (isEffectivelyVisible ? 'Hide this artefact on canvas' : 'Hide artefact (hidden by layer)')
                    : 'Show this artefact on canvas'}
                aria-label={artefact.visible ? 'Hide artefact' : 'Show artefact'}
                onclick={(e) => {
                    e.stopPropagation();
                    toggleArtefactVisibility(artefact);
                }}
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
                    {#if !artefact.visible}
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
        {/if}
        {#if rootNode && !picking && !extendMode}
            <span
                class="remove-btn"
                role="button"
                tabindex="0"
                title="Remove artefact"
                aria-label="Remove artefact"
                onclick={(e) => {
                    e.stopPropagation();
                    onRemove();
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        onRemove();
                    }
                }}
            >×</span>
        {/if}
    </div>

    {#if equalityMergeActive}
        <div class="eq-merge-panel">
            <div class="eq-merge-title">Merge equalised artefacts</div>
            <div class="eq-merge-hint">Check the dependencies to merge, then choose the one to keep.</div>
            {#each equalityMergeChildren as child (child.id)}
                <div class="eq-merge-row">
                    <input
                        id={`eq-merge-include-${artefact.id}-${child.id}`}
                        type="checkbox"
                        checked={ui.equalityMergeSelection.has(child.id)}
                        aria-label={`Merge ${getArtefactLabel(child)}`}
                        onchange={() => toggleEqualityMergeChild(child)}
                    />
                    <label
                        for={`eq-merge-include-${artefact.id}-${child.id}`}
                        class="eq-merge-label"
                        class:incompatible={equalityMergeState?.incompatible.has(child.id)}
                    >{getArtefactLabel(child)} ({child.sortName})</label>
                    <input
                        id={`eq-merge-survivor-${artefact.id}-${child.id}`}
                        type="radio"
                        name={`eq-merge-survivor-${artefact.id}`}
                        checked={ui.equalityMergeSurvivor === child.id}
                        disabled={!ui.equalityMergeSelection.has(child.id)}
                        aria-label={`Keep ${getArtefactLabel(child)}`}
                        onchange={() => setEqualityMergeSurvivor(child)}
                    />
                    <label
                        for={`eq-merge-survivor-${artefact.id}-${child.id}`}
                        class="eq-merge-keep"
                    >keep</label>
                </div>
            {/each}
            {#if equalityMergeState?.error}
                <div class="eq-merge-error">{equalityMergeState.error}</div>
            {/if}
            <div class="eq-merge-actions">
                <button type="button" class="eq-merge-cancel" onclick={cancelEqualityMerge}>Cancel</button>
                <button
                    type="button"
                    class="eq-merge-confirm"
                    disabled={!!equalityMergeState?.error}
                    onclick={performEqualityMerge}
                >Merge</button>
            </div>
        </div>
    {/if}

    {#if artefact && artefact.data}
        {#if Object.keys(artefact.dependencies).length > 0}
            <div class="node-children">
                {#each depEntries as [depKey, depArt]}
                    <ArtefactNode artefact={depArt} dependencyKey={depKey} parentArtefact={artefact} />
                {/each}
            </div>
        {/if}
    {/if}
</div>
