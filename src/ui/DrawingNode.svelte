<script lang="ts">
    import {
        allDrawings,
        ui,
        recordedStatementByDrawing,
        type StoreDrawing
    } from './store.svelte.ts';
    import {
        setActiveDrawing,
        setSelectedStructure,
        renameDrawingName,
        markDrawingAsRule,
        toggleDrawingAxiom,
        toggleAdditionalAssumption,
        deleteSelectedDrawings,
        setDrawingReversible,
        duplicateDrawing,
        toggleExportSelection,
        openProofEditor,
        suggestAdmittedProof,
        canMoveDrawingUp,
        canMoveDrawingDown,
        moveDrawingUp,
        moveDrawingDown
    } from './store.svelte.ts';
    import DrawingNode from './DrawingNode.svelte';
    import rocqIcon from './rocq-icon.svg';

    let {
        drawing,
        isChild = false,
        isSubstructure = false,
        sourceStructure = undefined,
        sourceDrawingName = undefined
    }: {
        drawing: StoreDrawing;
        isChild?: boolean;
        isSubstructure?: boolean;
        sourceStructure?: string;
        sourceDrawingName?: string;
    } = $props();

    let isActive = $derived(drawing.name === ui.activeDrawingName);
    let children = $derived(allDrawings().filter(d => d.parentName === drawing.name && d.name !== drawing.name));
    let recStatus = $derived(recordedStatementByDrawing().get(drawing.name));
    let canUp = $derived(!isSubstructure && canMoveDrawingUp(drawing.name));
    let canDown = $derived(!isSubstructure && canMoveDrawingDown(drawing.name));

    function onMoveUp(entry: StoreDrawing): void {
        moveDrawingUp(entry.name);
    }

    function onMoveDown(entry: StoreDrawing): void {
        moveDrawingDown(entry.name);
    }

    function onRename(entry: StoreDrawing): void {
        const newName = prompt(`Enter new name for drawing '${entry.name}':`, entry.name);
        if (!newName || !newName.trim() || newName.trim() === entry.name) return;
        renameDrawingName(entry.name, newName.trim());
    }

    function onToggleRule(entry: StoreDrawing): void {
        markDrawingAsRule(entry.name, !entry.drawing.isRule);
    }

    function onDelete(entry: StoreDrawing): void {
        deleteSelectedDrawings([entry.name]);
    }

    function onDuplicate(entry: StoreDrawing): void {
        duplicateDrawing(entry.name);
    }

    function onToggleReversible(entry: StoreDrawing): void {
        setDrawingReversible(entry.name, !entry.isReversible);
    }

    function onOpen(): void {
        if (isSubstructure && sourceStructure) {
            setSelectedStructure(sourceStructure);
            setActiveDrawing(sourceDrawingName ?? drawing.name);
        } else {
            setActiveDrawing(drawing.name);
        }
    }
</script>

<div
    class:active={isActive}
    class:proved={drawing.proved}
    class:first-order={!isChild && drawing.isFirstOrder}
    class:second-order={!isChild && drawing.isRule && !drawing.isFirstOrder}
    class:drawing-child-row={isChild}
    class="drawing-row"
>
    <div class="drawing-row-header">
        <input
            type="checkbox"
            class="export-checkbox"
            title="Include '{drawing.name}' in the next export"
            checked={ui.exportSelection.has(drawing.name)}
            onchange={() => toggleExportSelection(drawing.name)}
        />
        <span
            class="drawing-title"
            title="Drawing: {drawing.name} ({drawing.drawing.getAllLayers().length} layers, {drawing.drawing.getArtefacts().length} artefacts){drawing.isRule ? (drawing.isFirstOrder ? ' [First-Order Rule]' : ' [Rule]') : ''}{drawing.proved ? ' [Proved]' : ''}"
        >{drawing.localName ?? drawing.name}</span>
        {#if drawing.drawing.rocqProof}
            <button
                class="rocq-copy-btn"
                title="View and edit the attached proof of rule '{drawing.name}'"
                aria-label="View and edit the attached proofs of '{drawing.name}'"
                onclick={() => openProofEditor(drawing.name)}
            >
                <img class="rocq-copy-img" src={rocqIcon} alt="" width="14" height="14" aria-hidden="true" />
            </button>
        {:else if drawing.isFirstOrder}
            <button
                class="rocq-copy-btn rocq-copy-btn-greyed"
                title="No proof attached to first-order rule '{drawing.name}': generate an admitted lemma"
                aria-label="Generate admitted lemmas for first-order rule '{drawing.name}'"
                onclick={() => suggestAdmittedProof(drawing.name)}
            >
                <img class="rocq-copy-img" src={rocqIcon} alt="" width="14" height="14" aria-hidden="true" />
            </button>
        {/if}
        {#if isActive}
            <span class="active-badge" title="Currently active on canvas">Editing</span>
        {/if}
        {#if drawing.proved}
            <span class="proved-badge" title="First-order statement whose child layer has been proved in the root layer">Proved</span>
        {/if}
        {#if recStatus}
            {#if recStatus.isMain}
                <span class="rec-badge rec-main" title="Main statement being recorded">Recording</span>
            {:else if recStatus.proved}
                <span class="rec-badge rec-proved" title="Subgoal proved in the current recording">Proved in recording</span>
            {:else}
                <span class="rec-badge rec-pending" title="Subgoal that still needs a proof in the current recording">Pending proof</span>
            {/if}
        {/if}
        {#if drawing.isRule}
            {#if drawing.isAxiom}
                <span class="axiom-badge" title="Axiom of the algebraic structure">Axiom</span>
            {:else if drawing.isReversible}
                <span class="reversible-badge" title="Definition (reversible second-order rule)">Definition</span>
            {:else if drawing.isAdditionalAssumption}
                <span class="assumption-badge" title="Additional assumption in memory">Assumption</span>
            {/if}
            {#if drawing.isFirstOrder}
                <span class="first-order-badge" title="First-order rule: root layer has only one child">1<sup>st</sup>-Order</span>
            {:else if !isChild}
                <span class="second-order-badge" title="Second-order rule: root layer has several child layers">2<sup>nd</sup>-Order</span>
            {/if}
        {/if}
    </div>
    <div class="drawing-row-actions">
        {#if !isSubstructure}
            <span
                class="move-btn"
                class:disabled={!canUp}
                role="button"
                tabindex="0"
                title="Move drawing up"
                aria-label="Move drawing '{drawing.name}' up"
                onclick={(e) => {
                    e.stopPropagation();
                    if (canUp) onMoveUp(drawing);
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (canUp) onMoveUp(drawing);
                    }
                }}
            >↑</span>
            <span
                class="move-btn"
                class:disabled={!canDown}
                role="button"
                tabindex="0"
                title="Move drawing down"
                aria-label="Move drawing '{drawing.name}' down"
                onclick={(e) => {
                    e.stopPropagation();
                    if (canDown) onMoveDown(drawing);
                }}
                onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (canDown) onMoveDown(drawing);
                    }
                }}
            >↓</span>
        {/if}

        <button
            class="layer-btn"
            title={isSubstructure ? `Open in base structure '${sourceStructure}'` : `Open drawing '${drawing.name}'`}
            onclick={onOpen}
        >{isSubstructure ? `Open (${sourceStructure})` : 'Open'}</button>

        {#if !isSubstructure}
            <button class="layer-btn" title="Rename drawing '{drawing.name}'" aria-label="Rename drawing '{drawing.name}'" onclick={() => onRename(drawing)}>✎</button>

            {#if drawing.isRule && !drawing.isReversible}
                <button
                    class="layer-btn {drawing.isAxiom ? 'active' : ''}"
                    title={drawing.isAxiom ? 'Remove axiom status from this rule' : 'Mark this rule as an axiom'}
                    onclick={() => toggleDrawingAxiom(drawing.name)}
                >{drawing.isAxiom ? 'Unmark Axiom' : 'Axiom'}</button>
            {/if}

            {#if drawing.isRule && !drawing.isFirstOrder && !isChild}
                <label class="layer-btn reversible-checkbox-label" title="Declare this second-order rule as a definition (reversible rule)">
                    <input
                        type="checkbox"
                        checked={drawing.isReversible}
                        onchange={() => onToggleReversible(drawing)}
                    />
                    Definition
                </label>
            {/if}

            {#if drawing.isRule && !drawing.isAxiom && !drawing.isReversible}
                <label class="layer-btn" title="Toggle additional assumption in memory">
                    <input
                        type="checkbox"
                        checked={drawing.isAdditionalAssumption}
                        onchange={() => toggleAdditionalAssumption(drawing.name)}
                    />
                    Assume
                </label>
            {/if}

            <button class="layer-btn" title={drawing.isRule ? 'Remove the explicit rule marking from this drawing' : 'Explicitly mark this drawing as a rule'} onclick={() => onToggleRule(drawing)}>
                {drawing.isRule ? 'Unmark Rule' : 'Mark Rule'}
            </button>
            <button class="layer-btn dup-btn" title="Duplicate drawing '{drawing.name}'" onclick={() => onDuplicate(drawing)}>⧉</button>
            <button class="layer-btn row-delete-btn" title="Delete drawing '{drawing.name}'" onclick={() => onDelete(drawing)}>×</button>
        {:else}
            {#if drawing.isRule && !drawing.isAxiom && !drawing.isReversible}
                <label class="layer-btn" title="Toggle additional assumption for this substructure instance in the current structure">
                    <input
                        type="checkbox"
                        checked={drawing.isAdditionalAssumption}
                        onchange={() => toggleAdditionalAssumption(drawing.name)}
                    />
                    Assume
                </label>
            {/if}
        {/if}
    </div>
    {#if !isSubstructure && children.length > 0}
        <div class="drawing-children">
            {#each children as child (child.name)}
                <DrawingNode drawing={child} isChild />
            {/each}
        </div>
    {/if}
</div>
