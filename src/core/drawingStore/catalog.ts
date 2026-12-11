import { SortStore } from '../sorts';
import {
    type StructureDefinition,
    type StructureSubstructures,
    type RuleInstanceRef,
    type StructureSortDecl,
    type StructureCatalog,
    normalizeStructureDefinition,
    computeStructureAvailability,
    instantiateRuleInstance,
    materializeStructures,
    buildStructureCatalog
} from '../structures';
import type { Drawing } from '../drawing.svelte.ts';
import type { DrawingStoreState } from './state';
import { getAllDrawings } from './registry';
import { checkIsFirstOrder } from './flags';

/**
 * Materialize a rule instance. Plain rules are returned as-is; a virtual
 * substructure instance is cloned from its source with its artefact sorts remapped.
 */
export function instantiateRule(
    state: DrawingStoreState,
    ref: RuleInstanceRef,
    sortStore: SortStore
): Drawing | undefined {
    return instantiateRuleInstance(ref, name => state.drawings.get(name), sortStore);
}

/**
 * Resolve a rule name used by a proof trace. Stored drawings win; otherwise
 * the name is looked up among the virtual instances of every structure.
 */
export function resolveRuleInstanceByName(
    state: DrawingStoreState,
    name: string,
    sortStore: SortStore
): Drawing | undefined {
    const stored = state.drawings.get(name);
    if (stored) return stored;
    for (const structure of state.structures.values()) {
        const instance = getStructureRuleInstances(state, structure.name, sortStore).get(name);
        if (instance) {
            return instantiateRule(state, instance, sortStore);
        }
    }
    return undefined;
}

export function getStructures(state: DrawingStoreState): StructureDefinition[] {
    return Array.from(state.structures.values()).map(s => ({
        name: s.name,
        sorts: s.sorts ? JSON.parse(JSON.stringify(s.sorts)) : undefined,
        substructures: s.substructures ? JSON.parse(JSON.stringify(s.substructures)) : undefined
    }));
}

export function getStructure(state: DrawingStoreState, name: string): StructureDefinition | undefined {
    const s = state.structures.get(name);
    return s ? {
        name: s.name,
        sorts: s.sorts ? JSON.parse(JSON.stringify(s.sorts)) : undefined,
        substructures: s.substructures ? JSON.parse(JSON.stringify(s.substructures)) : undefined
    } : undefined;
}

/**
 * Add or replace a structure.
 */
export function setStructure(
    state: DrawingStoreState,
    nameOrDef: string | StructureDefinition,
    sortsOrSortStore?: StructureSortDecl[] | SortStore,
    substructures?: StructureSubstructures,
    sortStore?: SortStore
): "added" | "replaced" | "kept" {
    let rawDef: StructureDefinition;
    let actualSortStore: SortStore | undefined = sortStore;

    if (typeof nameOrDef === 'string') {
        if (sortsOrSortStore instanceof SortStore) {
            actualSortStore = sortsOrSortStore;
            rawDef = { name: nameOrDef, substructures };
        } else if (Array.isArray(sortsOrSortStore)) {
            rawDef = { name: nameOrDef, sorts: sortsOrSortStore, substructures };
        } else {
            rawDef = { name: nameOrDef, substructures };
        }
    } else {
        rawDef = nameOrDef;
        if (sortsOrSortStore instanceof SortStore) {
            actualSortStore = sortsOrSortStore;
        }
    }

    const def = normalizeStructureDefinition(rawDef);
    const existing = state.structures.get(def.name);
    let result: "added" | "replaced" | "kept";
    if (!existing) {
        state.structures.set(def.name, def);
        result = "added";
    } else {
        const sameSub = JSON.stringify(existing.substructures ?? {}) === JSON.stringify(def.substructures ?? {});
        const sameSorts = JSON.stringify(existing.sorts ?? []) === JSON.stringify(def.sorts ?? []);
        if (sameSub && sameSorts) {
            result = "kept";
        } else {
            state.structures.set(def.name, def);
            result = "replaced";
        }
    }
    if (actualSortStore) {
        syncStructureSorts(state, actualSortStore);
    }
    return result;
}

/**
 * Synchronize substructure sorts of all structures into the given SortStore.
 */
export function syncStructureSorts(state: DrawingStoreState, sortStore: SortStore): void {
    const inUse = (sortName: string): boolean => {
        for (const entry of state.drawings.values()) {
            if (entry.getArtefacts().some(a => a.sortName === sortName)) return true;
        }
        return false;
    };
    materializeStructures(Array.from(state.structures.values()), sortStore, { isSortInUse: inUse });
}

export function getStructureCatalog(state: DrawingStoreState, name: string): StructureCatalog | undefined {
    const s = state.structures.get(name);
    if (!s) return undefined;
    return buildStructureCatalog(
        s,
        n => getStructure(state, n),
        () => getAllDrawings(state),
        state.additionalAssumptions,
        d => checkIsFirstOrder(d)
    );
}

export function getStructureRuleNames(state: DrawingStoreState, name: string, sortStore: SortStore): Set<string> {
    const s = state.structures.get(name);
    if (!s) return new Set();
    return computeStructureAvailability(s, n => getStructure(state, n), () => getAllDrawings(state), sortStore, state.additionalAssumptions).ruleNames;
}

export function getStructureRuleInstances(state: DrawingStoreState, name: string, sortStore: SortStore): Map<string, RuleInstanceRef> {
    const s = state.structures.get(name);
    if (!s) return new Map();
    return computeStructureAvailability(s, n => getStructure(state, n), () => getAllDrawings(state), sortStore, state.additionalAssumptions).instances;
}

export function getStructureSortNames(state: DrawingStoreState, name: string, sortStore: SortStore): Set<string> {
    const s = state.structures.get(name);
    if (!s) return new Set(["Equality"]);
    return computeStructureAvailability(s, n => getStructure(state, n), () => getAllDrawings(state), sortStore, state.additionalAssumptions).sortNames;
}
