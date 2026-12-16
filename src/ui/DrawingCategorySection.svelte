<script lang="ts">
    import DrawingNode from './DrawingNode.svelte';
    import type { CatalogDrawingItem, SubstructureCatalogNode } from '../core/structures';
    import type { StoreDrawing } from './store.svelte.ts';
    import DrawingCategorySection from './DrawingCategorySection.svelte';

    let {
        title,
        items,
        substructures,
        categoryKey,
        isNested = false
    }: {
        title: string;
        items: CatalogDrawingItem[];
        substructures?: SubstructureCatalogNode[];
        categoryKey: 'axioms' | 'additionalAssumptions' | 'definitions' | 'derived' | 'other';
        isNested?: boolean;
    } = $props();

    function toStoreDrawing(item: CatalogDrawingItem): StoreDrawing {
        return {
            name: item.name,
            drawing: item.drawing,
            structureName: item.sourceStructure,
            localName: item.localName,
            parentName: item.parentName,
            isRule: item.isRule,
            isFirstOrder: item.isFirstOrder,
            isReversible: item.isReversible,
            isAxiom: item.isAxiom,
            isAdditionalAssumption: item.isAdditionalAssumption
        };
    }

    function hasItemsInSub(sub: SubstructureCatalogNode): boolean {
        if (sub[categoryKey].length > 0) return true;
        return sub.substructures.some(hasItemsInSub);
    }

    let hasAnyItems = $derived(items.length > 0 || (substructures?.some(hasItemsInSub) ?? false));
    let defaultOpen = $derived(
        categoryKey !== 'axioms' && categoryKey !== 'definitions' && categoryKey !== 'derived'
    );
</script>

{#if isNested}
    {#each items as item (item.name)}
        <DrawingNode
            drawing={toStoreDrawing(item)}
            isSubstructure={item.isSubstructure}
            sourceStructure={item.sourceStructure}
            sourceDrawingName={item.sourceDrawingName}
        />
    {/each}
    {#if substructures}
        {#each substructures as sub (sub.name)}
            {#if hasItemsInSub(sub)}
                <details open class="substructure-group">
                    <summary class="substructure-group-title">{sub.name}</summary>
                    <div class="substructure-group-content">
                        <DrawingCategorySection
                            title={sub.name}
                            items={sub[categoryKey]}
                            substructures={sub.substructures}
                            {categoryKey}
                            isNested={true}
                        />
                    </div>
                </details>
            {/if}
        {/each}
    {/if}
{:else}
    <details open={defaultOpen} class="drawing-category-group">
        <summary class="drawing-category-title">
            <span>{title} ({items.length + (substructures ? substructures.reduce((acc, s) => acc + s[categoryKey].length, 0) : 0)})</span>
        </summary>
        <div class="drawing-category-content">
            {#if !hasAnyItems}
                <div class="category-empty-msg">No {title.toLowerCase()}.</div>
            {:else}
                {#each items as item (item.name)}
                    <DrawingNode
                        drawing={toStoreDrawing(item)}
                        isSubstructure={item.isSubstructure}
                        sourceStructure={item.sourceStructure}
                        sourceDrawingName={item.sourceDrawingName}
                    />
                {/each}

                {#if substructures}
                    {#each substructures as sub (sub.name)}
                        {#if hasItemsInSub(sub)}
                            <details open class="substructure-group">
                                <summary class="substructure-group-title">{sub.name}</summary>
                                <div class="substructure-group-content">
                                    <DrawingCategorySection
                                        title={sub.name}
                                        items={sub[categoryKey]}
                                        substructures={sub.substructures}
                                        {categoryKey}
                                        isNested={true}
                                    />
                                </div>
                            </details>
                        {/if}
                    {/each}
                {/if}
            {/if}
        </div>
    </details>
{/if}
