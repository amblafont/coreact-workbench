import type { SortStore, SortDefinition } from './sorts';
import { Drawing, reversibleNonConclusionSortNames } from './drawing.svelte.ts';
import { DrawingStore } from './drawingStore';

export interface StructureSubstructureDef {
    sorts: string[];
    rules?: string[];
}

export type StructureSubstructures = Record<string, StructureSubstructureDef>;

export interface StructureDefinition {
    name: string;
    substructures?: StructureSubstructures;
    rules: string[];
}

export interface ParsedStructureRule {
    raw: string;
    sourceName: string;
    substructure?: string;
}

export interface SubstructureInfo {
    structure: string;
    name: string;
    source: string;
    remap: Record<string, string>;
}

export interface RuleInstanceRef {
    /** Canonical, deterministic name used for matching, proof traces and export. */
    name: string;
    /** Name shown in UI for the selected structure. */
    displayName: string;
    /** Name of the stored drawing from which this rule is instantiated. */
    sourceName: string;
    /** Substructure remapping details if this is a substructure rule instance. */
    substructure?: SubstructureInfo;
}

export interface DerivedSubstructureSort {
    fullName: string;
    structure: string;
    substructure: string;
    sourceSort: string;
    deps: Record<string, string>;
}

export interface StructureAvailability {
    ruleNames: Set<string>;
    sortNames: Set<string>;
    instances: Map<string, RuleInstanceRef>;
    derivedSorts: Map<string, DerivedSubstructureSort>;
}

/** Canonical internal name of a substructure sort. */
export function substructureSortName(structureName: string, substructureName: string, baseSortName: string): string {
    return `${structureName}.${substructureName}.${baseSortName}`;
}

/** Canonical internal name of a substructure rule instance. */
export function substructureRuleName(structureName: string, substructureName: string, baseRuleName: string): string {
    return `${structureName}.${substructureName}.${baseRuleName}`;
}

/** Parse a canonical substructure sort name into its components, or null if plain. */
export function parseSubstructureSortName(fullName: string): { structure: string; substructure: string; baseSort: string } | null {
    const parts = fullName.split('.');
    if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
        return { structure: parts[0], substructure: parts[1], baseSort: parts[2] };
    }
    return null;
}

/**
 * Format a sort name for display. When a structure is selected, its own
 * substructure sorts are shown as `<sub>.<Sort>`. Otherwise, the full name is kept.
 */
export function formatSortNameForStructure(sortName: string, selectedStructure: string | null): string {
    const parsed = parseSubstructureSortName(sortName);
    if (!parsed) return sortName;
    if (selectedStructure && parsed.structure === selectedStructure) {
        return `${parsed.substructure}.${parsed.baseSort}`;
    }
    return sortName;
}

/**
 * Format a rule name for display. When a structure is selected, its own
 * substructure rules are shown as `<sub>.<Rule>`. Otherwise, the full name is kept.
 */
export function formatRuleNameForStructure(ruleName: string, selectedStructure: string | null): string {
    const parts = ruleName.split('.');
    if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
        if (selectedStructure && parts[0] === selectedStructure) {
            return `${parts[1]}.${parts[2]}`;
        }
        return ruleName;
    }
    return ruleName;
}

/** Normalize a structure definition, rejecting invalid names. */
export function normalizeStructureDefinition(def: StructureDefinition): StructureDefinition {
    if (!def || typeof def !== 'object') {
        throw new Error("Consistency Check Failed: Structure definition must be an object.");
    }
    const name = typeof def.name === 'string' ? def.name.trim() : '';
    if (!name) {
        throw new Error("Consistency Check Failed: Structure name cannot be empty.");
    }
    if (name.includes('.')) {
        throw new Error("Consistency Check Failed: Structure name cannot contain dots.");
    }

    let substructures: StructureSubstructures | undefined;
    if (def.substructures && typeof def.substructures === 'object') {
        substructures = {};
        for (const [subKey, rawSub] of Object.entries(def.substructures as Record<string, unknown>)) {
            const trimmedKey = subKey.trim();
            if (!trimmedKey) {
                throw new Error("Consistency Check Failed: Substructure name cannot be empty.");
            }
            if (trimmedKey.includes('.')) {
                throw new Error("Consistency Check Failed: Substructure name cannot contain dots.");
            }
            if (!rawSub || typeof rawSub !== 'object' || Array.isArray(rawSub)) {
                throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' must be an object with 'sorts' and optional 'rules'.`);
            }
            const subObj = rawSub as Record<string, unknown>;
            if (!Array.isArray(subObj.sorts)) {
                throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' must have an array of sort names.`);
            }
            const seenSorts = new Set<string>();
            const cleanedSorts: string[] = [];
            for (const s of subObj.sorts) {
                if (typeof s !== 'string' || !s.trim()) {
                    throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' contains an invalid sort name.`);
                }
                const sortTrimmed = s.trim();
                if (sortTrimmed === 'Equality') {
                    throw new Error("Consistency Check Failed: The built-in Equality sort cannot be part of a substructure.");
                }
                if (!seenSorts.has(sortTrimmed)) {
                    seenSorts.add(sortTrimmed);
                    cleanedSorts.push(sortTrimmed);
                }
            }
            const rawRules = subObj.rules ?? [];
            if (!Array.isArray(rawRules)) {
                throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' rules must be an array of rule names.`);
            }
            const seenSubRules = new Set<string>();
            const cleanedSubRules: string[] = [];
            for (const r of rawRules) {
                if (typeof r !== 'string' || !r.trim()) {
                    throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' contains an invalid rule name.`);
                }
                const trimmedRule = r.trim();
                if (!seenSubRules.has(trimmedRule)) {
                    seenSubRules.add(trimmedRule);
                    cleanedSubRules.push(trimmedRule);
                }
            }
            substructures[trimmedKey] = { sorts: cleanedSorts, rules: cleanedSubRules };
        }
    }

    if (!Array.isArray(def.rules)) {
        throw new Error(`Consistency Check Failed: Structure '${name}' must have an array of rule names.`);
    }
    const seenRules = new Set<string>();
    const cleanedRules: string[] = [];
    for (const r of def.rules) {
        if (typeof r !== 'string') {
            throw new Error(`Consistency Check Failed: Structure '${name}' must have an array of rule names.`);
        }
        if (!r.trim()) {
            throw new Error(`Consistency Check Failed: Structure '${name}' contains an empty rule name.`);
        }
        const trimmedRule = r.trim();
        if (!seenRules.has(trimmedRule)) {
            seenRules.add(trimmedRule);
            cleanedRules.push(trimmedRule);
        }
    }

    const result: StructureDefinition = { name, rules: cleanedRules };
    if (substructures && Object.keys(substructures).length > 0) {
        result.substructures = substructures;
    }
    return result;
}

/** Return the sorts introduced in the conclusion layer of a reversible second-order rule. */
export function reversibleConclusionSortNames(rule: Drawing): Set<string> | null {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) return null;
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length < 2) return null;
    const conclusionLayers = childLayers.filter(child =>
        !layers.some(layer => layer.parentId === child.id)
    );
    if (conclusionLayers.length !== 1) return null;
    const conclusion = conclusionLayers[0];
    const sorts = new Set<string>();
    for (const artefact of rule.getArtefacts()) {
        if (artefact.layerId === conclusion.id && artefact.sortName !== "Equality") {
            sorts.add(artefact.sortName);
        }
    }
    return sorts;
}

/** Compute remap dictionary for a substructure given known sort mappings. */
function buildSubstructureDeps(
    sourceDef: SortDefinition,
    subRemap: Map<string, string>
): Record<string, string> {
    const deps: Record<string, string> = {};
    for (const [depKey, depSort] of Object.entries(sourceDef.dependencies)) {
        deps[depKey] = subRemap.get(depSort) ?? depSort;
    }
    return deps;
}

/**
 * Compute the closure of available rules, available sorts, rule instances, and
 * derived substructure sorts for a structure definition.
 *
 * This function is read-only and does not mutate SortStore or DrawingStore.
 */
export function computeStructureAvailability(
    structure: StructureDefinition,
    getAllRules: () => Array<{ name: string; drawing: Drawing }>,
    sortStore?: SortStore
): StructureAvailability {
    const ruleNames = new Set<string>();
    const sortNames = new Set<string>(["Equality"]);
    const instances = new Map<string, RuleInstanceRef>();
    const derivedSorts = new Map<string, DerivedSubstructureSort>();

    const rules = getAllRules().filter(entry => entry.drawing.isRule);
    const rulesByName = new Map(rules.map(entry => [entry.name, entry]));

    // Map each substructure name to a map of baseSort -> canonical substructure sort name
    const substructureRemaps = new Map<string, Map<string, string>>();
    if (structure.substructures) {
        for (const [subName, subDef] of Object.entries(structure.substructures)) {
            const remap = new Map<string, string>();
            for (const baseSort of subDef.sorts) {
                const fullName = substructureSortName(structure.name, subName, baseSort);
                remap.set(baseSort, fullName);
            }
            substructureRemaps.set(subName, remap);
        }
    }

    // Register initial derived sort records for declared substructure sorts
    for (const [subName, remap] of substructureRemaps) {
        for (const [baseSort, fullName] of remap) {
            const sourceDef = sortStore?.getSort(baseSort);
            const deps = sourceDef ? buildSubstructureDeps(sourceDef, remap) : {};
            derivedSorts.set(fullName, {
                fullName,
                structure: structure.name,
                substructure: subName,
                sourceSort: baseSort,
                deps
            });
        }
    }

    const addInstance = (ref: RuleInstanceRef, contributeSorts: boolean): boolean => {
        const inserted = !instances.has(ref.name);
        if (inserted) {
            instances.set(ref.name, ref);
            ruleNames.add(ref.name);
        }
        if (contributeSorts) {
            const entry = rulesByName.get(ref.sourceName);
            if (entry) {
                const remap = ref.substructure?.remap;
                for (const art of entry.drawing.getArtefacts()) {
                    const sort = remap ? (remap[art.sortName] ?? art.sortName) : art.sortName;
                    sortNames.add(sort);
                }
            }
        }
        return inserted;
    };

    // Explicitly listed top-level rules
    for (const rawRule of structure.rules) {
        const sourceName = rawRule.trim();
        const entry = rulesByName.get(sourceName);
        if (!entry) continue;
        addInstance({
            name: sourceName,
            displayName: sourceName,
            sourceName
        }, true);
    }

    // Explicitly listed substructure rules
    if (structure.substructures) {
        for (const [subName, subDef] of Object.entries(structure.substructures)) {
            const subRemap = substructureRemaps.get(subName);
            if (!subRemap) continue;
            for (const rawRule of (subDef.rules ?? [])) {
                const sourceName = rawRule.trim();
                const entry = rulesByName.get(sourceName);
                if (!entry) continue;

                if (entry.drawing.isReversible) {
                    const conclusionSorts = reversibleConclusionSortNames(entry.drawing);
                    if (conclusionSorts) {
                        for (const cSort of conclusionSorts) {
                            if (!subRemap.has(cSort)) {
                                const fullName = substructureSortName(structure.name, subName, cSort);
                                subRemap.set(cSort, fullName);
                                const cDef = sortStore?.getSort(cSort);
                                const deps = cDef ? buildSubstructureDeps(cDef, subRemap) : {};
                                derivedSorts.set(fullName, {
                                    fullName,
                                    structure: structure.name,
                                    substructure: subName,
                                    sourceSort: cSort,
                                    deps
                                });
                                sortNames.add(fullName);
                            }
                        }
                    }
                }

                const canonicalName = substructureRuleName(structure.name, subName, sourceName);
                const displayName = `${subName}.${sourceName}`;
                addInstance({
                    name: canonicalName,
                    displayName,
                    sourceName,
                    substructure: {
                        structure: structure.name,
                        name: subName,
                        source: sourceName,
                        remap: Object.fromEntries(subRemap)
                    }
                }, true);
            }
        }
    }

    const expandSortDependencies = (): boolean => {
        let added = false;
        const pending = [...sortNames];
        while (pending.length > 0) {
            const sortName = pending.pop()!;
            // Check derivedSorts first, then sortStore
            const derived = derivedSorts.get(sortName);
            const deps = derived
                ? Object.values(derived.deps)
                : sortStore?.getSort(sortName)
                    ? Object.values(sortStore.getSort(sortName)!.dependencies)
                    : [];
            for (const dep of deps) {
                if (!sortNames.has(dep)) {
                    sortNames.add(dep);
                    pending.push(dep);
                    added = true;
                }
            }
        }
        return added;
    };

    let changed = true;
    while (changed) {
        changed = expandSortDependencies();

        // Check stored rules for plain availability
        for (const entry of rules) {
            if (!ruleNames.has(entry.name)) {
                if (entry.drawing.isReversible) {
                    const requiredSorts = reversibleNonConclusionSortNames(entry.drawing);
                    if (requiredSorts && [...requiredSorts].every(s => sortNames.has(s))) {
                        addInstance({
                            name: entry.name,
                            displayName: entry.name,
                            sourceName: entry.name
                        }, true);
                        changed = true;
                        continue;
                    }
                }

                const trace = entry.drawing.proofTrace;
                if (trace && trace.usedRuleNames.every(used => ruleNames.has(used))) {
                    if (addInstance({
                        name: entry.name,
                        displayName: entry.name,
                        sourceName: entry.name
                    }, false)) {
                        changed = true;
                    }
                }
            }
        }

        // Check substructure-remapped rules for each declared substructure
        for (const [subName, subRemap] of substructureRemaps) {
            for (const entry of rules) {
                const canonicalName = substructureRuleName(structure.name, subName, entry.name);
                if (ruleNames.has(canonicalName)) continue;

                const ruleSorts = new Set(entry.drawing.getArtefacts().map(a => a.sortName));
                const usesAnySubSort = [...ruleSorts].some(s => subRemap.has(s));
                if (!usesAnySubSort) continue;

                // Reversible second-order rule remapped under this substructure
                if (entry.drawing.isReversible) {
                    const requiredSorts = reversibleNonConclusionSortNames(entry.drawing);
                    if (requiredSorts) {
                        const allNonConclusionAvail = [...requiredSorts].every(s => {
                            const remapped = subRemap.get(s) ?? s;
                            return sortNames.has(remapped);
                        });

                        if (allNonConclusionAvail) {
                            // Automatically add any conclusion sorts to the substructure
                            const conclusionSorts = reversibleConclusionSortNames(entry.drawing);
                            if (conclusionSorts) {
                                for (const cSort of conclusionSorts) {
                                    if (!subRemap.has(cSort)) {
                                        const fullName = substructureSortName(structure.name, subName, cSort);
                                        subRemap.set(cSort, fullName);
                                        const cDef = sortStore?.getSort(cSort);
                                        const deps = cDef ? buildSubstructureDeps(cDef, subRemap) : {};
                                        derivedSorts.set(fullName, {
                                            fullName,
                                            structure: structure.name,
                                            substructure: subName,
                                            sourceSort: cSort,
                                            deps
                                        });
                                        sortNames.add(fullName);
                                        changed = true;
                                    }
                                }
                            }

                            const displayName = `${subName}.${entry.name}`;
                            addInstance({
                                name: canonicalName,
                                displayName,
                                sourceName: entry.name,
                                substructure: {
                                    structure: structure.name,
                                    name: subName,
                                    source: entry.name,
                                    remap: Object.fromEntries(subRemap)
                                }
                            }, true);
                            changed = true;
                            continue;
                        }
                    }
                }

                // Proof-trace-derived rules under this substructure
                const trace = entry.drawing.proofTrace;
                if (trace) {
                    const transportUsed = (used: string): string => {
                        const remappedUsed = substructureRuleName(structure.name, subName, used);
                        return ruleNames.has(remappedUsed) ? remappedUsed : used;
                    };
                    const traceSatisfied = trace.usedRuleNames.every(used => ruleNames.has(transportUsed(used)));
                    if (traceSatisfied) {
                        const displayName = `${subName}.${entry.name}`;
                        if (addInstance({
                            name: canonicalName,
                            displayName,
                            sourceName: entry.name,
                            substructure: {
                                structure: structure.name,
                                name: subName,
                                source: entry.name,
                                remap: Object.fromEntries(subRemap)
                            }
                        }, false)) {
                            changed = true;
                        }
                    }
                }
            }
        }
    }

    expandSortDependencies();

    for (const ref of instances.values()) {
        if (ref.substructure) {
            const subRemap = substructureRemaps.get(ref.substructure.name);
            if (subRemap) {
                ref.substructure.remap = Object.fromEntries(subRemap);
            }
        }
    }

    return { ruleNames, sortNames, instances, derivedSorts };
}

/**
 * Synchronize all substructure sorts from all structures into the given SortStore.
 * Materializes declared and reversible conclusion substructure sorts, and removes
 * unused obsolete substructure sorts.
 */
export function syncStructuresToSortStore(
    structures: StructureDefinition[],
    getAllRules: () => Array<{ name: string; drawing: Drawing }>,
    sortStore: SortStore,
    isSortInUse?: (sortName: string) => boolean
): void {
    const allDerived = new Map<string, DerivedSubstructureSort>();
    for (const structure of structures) {
        const avail = computeStructureAvailability(structure, getAllRules, sortStore);
        for (const [name, derived] of avail.derivedSorts) {
            allDerived.set(name, derived);
        }
    }

    // Materialize or update each derived sort in dependency order
    const visited = new Set<string>();
    const materialize = (derived: DerivedSubstructureSort): void => {
        if (visited.has(derived.fullName)) return;
        visited.add(derived.fullName);

        // Materialize any dependency that is also a derived sort first
        for (const depSort of Object.values(derived.deps)) {
            const depDerived = allDerived.get(depSort);
            if (depDerived) {
                materialize(depDerived);
            }
        }

        const sourceDef = sortStore.getSort(derived.sourceSort);
        if (!sourceDef) return;

        // Recompute dependencies against the latest registered sorts
        const existing = sortStore.getSort(derived.fullName);
        if (existing) {
            existing.dependencies = { ...derived.deps };
            existing.attributes = JSON.parse(JSON.stringify(sourceDef.attributes));
            existing.drawFunction = sourceDef.drawFunction;
            existing.initContext = sourceDef.initContext;
            existing.equations = sourceDef.equations;
            existing.substructureOf = {
                structure: derived.structure,
                substructure: derived.substructure,
                source: derived.sourceSort
            };
            if (sourceDef.source) {
                existing.source = {
                    drawBody: sourceDef.source.drawBody,
                    requires: [...sourceDef.source.requires]
                };
            }
        } else {
            sortStore.newSort(
                derived.fullName,
                derived.deps,
                JSON.parse(JSON.stringify(sourceDef.attributes)),
                sourceDef.drawFunction,
                sourceDef.initContext,
                sourceDef.equations.map(eq => eq.raw)
            );
            const created = sortStore.getSort(derived.fullName)!;
            created.substructureOf = {
                structure: derived.structure,
                substructure: derived.substructure,
                source: derived.sourceSort
            };
            if (sourceDef.source) {
                created.source = {
                    drawBody: sourceDef.source.drawBody,
                    requires: [...sourceDef.source.requires]
                };
            }
        }
    };

    for (const derived of allDerived.values()) {
        materialize(derived);
    }

    // Clean up substructure sorts that are no longer part of any structure and not in use
    for (const sortDef of sortStore.getAllSorts()) {
        if (sortDef.substructureOf && !allDerived.has(sortDef.name)) {
            if (!isSortInUse || !isSortInUse(sortDef.name)) {
                sortStore.removeSort(sortDef.name);
            }
        }
    }
}

/**
 * Return all substructure rule instances across all structures.
 * Used when no structure is selected so users can apply substructure rules globally.
 */
export function getAllSubstructureRuleInstances(
    structures: StructureDefinition[],
    getAllRules: () => Array<{ name: string; drawing: Drawing }>,
    sortStore?: SortStore
): Map<string, RuleInstanceRef> {
    const allInstances = new Map<string, RuleInstanceRef>();
    for (const structure of structures) {
        const avail = computeStructureAvailability(structure, getAllRules, sortStore);
        for (const [name, ref] of avail.instances) {
            if (ref.substructure) {
                allInstances.set(name, {
                    ...ref,
                    displayName: name
                });
            }
        }
    }
    return allInstances;
}

/**
 * Materialize a rule instance on demand. Plain rules are returned directly;
 * substructure rule copies are cloned and have their artefact sorts remapped.
 */
export function instantiateRuleInstance(
    ref: RuleInstanceRef,
    getStoredDrawing: (name: string) => Drawing | undefined,
    sortStore: SortStore
): Drawing | undefined {
    const source = getStoredDrawing(ref.sourceName);
    if (!source) return undefined;
    if (!ref.substructure) {
        return source;
    }
    const remap = ref.substructure.remap;
    const saved = DrawingStore.drawingToSavedDrawing(ref.name, source);
    saved.artefacts = saved.artefacts.map(artefact => ({
        ...artefact,
        sortName: remap[artefact.sortName] ?? artefact.sortName
    }));
    saved.rocqProof = undefined;
    saved.proofTrace = undefined;
    return DrawingStore.hydrateDrawing(saved, sortStore);
}
