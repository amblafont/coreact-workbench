<script lang="ts">
    import { onMount } from 'svelte';
    import Canvas from './Canvas.svelte';
    import SplitHandle from './SplitHandle.svelte';
    import LayersTree from './LayersTree.svelte';
    import ArtefactMenu from './ArtefactMenu.svelte';
    import DrawingsStorePanel from './DrawingsStorePanel.svelte';
    import Inspector from './Inspector.svelte';
    import RuleApplications from './RuleApplications.svelte';
    import Toasts from './Toasts.svelte';
    import {
        ui,
        applyPersistedPanelWidths,
        persistPanelWidths,
        unmarkInvalidRules,
        toggleProofRecording,
        canUndoProofStep,
        undoProofStep,
        pendingProofCount,
        structureNames,
        setSelectedStructure,
        drawingStore,
        sortStore
    } from './store.svelte.ts';

    // Drop a selection whose structure disappeared (for example after the
    // workspace is cleared or a structure is renamed by an import).
    $effect(() => {
        const names = structureNames();
        if (ui.selectedStructure !== null && !names.includes(ui.selectedStructure)) {
            ui.selectedStructure = null;
        }
    });

    const LEFT_MIN = 180;
    const LEFT_MAX = 480;
    const RIGHT_MIN = 180;
    const RIGHT_MAX = 640;

    onMount(() => {
        applyPersistedPanelWidths();
    });

    $effect(() => {
        void ui.leftPanelWidth;
        void ui.rightPanelWidth;
        persistPanelWidths();
    });

    $effect(() => {
        unmarkInvalidRules();
    });

    $effect(() => {
        drawingStore.syncStructureSorts(sortStore);
    });

</script>

<div id="app">
    <div id="menu" style:width={`${ui.leftPanelWidth}px`}>
        <div class="menu-header">
            <h2>Layers & Artefacts</h2>
        </div>

        <div class="structure-selector">
            <label for="structure-select">Structure</label>
            <select
                id="structure-select"
                value={ui.selectedStructure ?? ''}
                onchange={(event) => {
                    const value = (event.currentTarget as HTMLSelectElement).value;
                    setSelectedStructure(value || null);
                }}
            >
                <option value="">All (no structure)</option>
                {#each structureNames() as name (name)}
                    <option value={name}>{name}</option>
                {/each}
            </select>
        </div>

        <DrawingsStorePanel />

        <LayersTree />

        <div class="artefacts-header">
            <h3 class="panel-subtitle">Artefacts</h3>
        </div>
        <ArtefactMenu />
    </div>

    <SplitHandle
        min={LEFT_MIN}
        max={LEFT_MAX}
        getStartWidth={() => ui.leftPanelWidth}
        onWidth={(w) => { ui.leftPanelWidth = w; }}
    />

    <div id="canvas-column">
        <Canvas />
    </div>

    <SplitHandle
        min={RIGHT_MIN}
        max={RIGHT_MAX}
        reverse
        getStartWidth={() => ui.rightPanelWidth}
        onWidth={(w) => { ui.rightPanelWidth = w; }}
    />

    <div id="right-panel" style:width={`${ui.rightPanelWidth}px`}>
        <div id="rules-panel">
            <div class="rules-header">
                <div class="rules-title-row">
                    <button
                        class="panel-toggle-btn"
                        class:collapsed={ui.rulesPanelCollapsed}
                        title={ui.rulesPanelCollapsed ? 'Expand Applicable Rules panel' : 'Collapse Applicable Rules panel'}
                        aria-label={ui.rulesPanelCollapsed ? 'Expand panel' : 'Collapse panel'}
                        onclick={() => { ui.rulesPanelCollapsed = !ui.rulesPanelCollapsed; }}
                    ></button>
                    <h2>Applicable Rules</h2>
                </div>
                <div class="proof-controls">
                    <button
                        class="layer-btn proof-undo-btn"
                        title="Undo the last proof step"
                        aria-label="Undo the last proof step"
                        disabled={!ui.recordingActive || !canUndoProofStep()}
                        onclick={() => { undoProofStep(); }}
                    >
                        ↶
                    </button>
                    <button
                        class="layer-btn rocq-rec-btn"
                        title="Start or stop proof recording for the active drawing"
                        onclick={toggleProofRecording}
                    >
                        {ui.recordingActive ? (pendingProofCount() > 0 ? `Stop Proof (${pendingProofCount()} pending)` : 'Stop Proof') : 'Start Proof'}
                    </button>
                </div>
            </div>
            {#if !ui.rulesPanelCollapsed}
                <div id="rules-content">
                    <RuleApplications />
                </div>
            {/if}
        </div>

        <div id="inspector">
            <h2>Inspector</h2>
            <Inspector />
        </div>
    </div>

    <Toasts />
</div>
