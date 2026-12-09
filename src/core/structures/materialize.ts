import type { AttributeType, SortDefinition, SortStore } from '../sorts';
import type { StructureDefinition } from './types';
import { structureSortName, substructureSortName } from './naming';
import { buildModuleApi, compileDrawFunction, parseRequires, topologicalOrder } from '../../hrx/moduleRuntime';

export interface MaterializeOptions {
    /** Custom JS draw bodies keyed by `<structure>/<localSortPath>` (e.g. `category/Vertex` or `category/sub.Edge`). */
    sortSources?: Map<string, string>;
    /** Structure-scoped or global module sources. */
    moduleSources?: Map<string, { source: string; requires: string[] }>;
    /** Callback to check if a sort is currently in use in drawings before removing. */
    isSortInUse?: (sortName: string) => boolean;
}

/** Topologically order structures by substructure and copyOf dependencies. */
export function orderStructuresByDependency(structures: StructureDefinition[]): StructureDefinition[] {
    const structMap = new Map(structures.map(s => [s.name, s]));
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const ordered: StructureDefinition[] = [];

    function visit(name: string) {
        if (visited.has(name)) return;
        if (visiting.has(name)) {
            throw new Error(`Consistency Check Failed: Cyclic dependency detected involving structure '${name}'.`);
        }
        visiting.add(name);
        const s = structMap.get(name);
        if (s) {
            // Check substructures
            if (s.substructures) {
                for (const sub of Object.values(s.substructures)) {
                    if (sub.structure !== name && structMap.has(sub.structure)) {
                        visit(sub.structure);
                    }
                }
            }
            // Check sort copyOf references
            if (s.sorts) {
                for (const sortDecl of s.sorts) {
                    if (sortDecl.copyOf && sortDecl.copyOf.includes('.')) {
                        const targetStruct = sortDecl.copyOf.split('.')[0];
                        if (targetStruct !== name && structMap.has(targetStruct)) {
                            visit(targetStruct);
                        }
                    }
                }
            }
        }
        visiting.delete(name);
        visited.add(name);
        if (s) ordered.push(s);
    }

    for (const s of structures) {
        visit(s.name);
    }
    return ordered;
}

/**
 * Materializes all sorts for all structures into SortStore.
 */
export function materializeStructures(
    structures: StructureDefinition[],
    sortStore: SortStore,
    options: MaterializeOptions = {}
): void {
    const ordered = orderStructuresByDependency(structures);
    const allMaterializedSortNames = new Set<string>();

    const getModuleApiForStructure = (structName: string, drawBody: string): Record<string, unknown> => {
        const allModules = sortStore.getAllModuleSources();
        if (options.moduleSources) {
            for (const [k, v] of options.moduleSources) {
                if (!allModules.has(k)) allModules.set(k, v);
            }
        }
        const reqs = parseRequires(drawBody);
        const resolvedSources = new Map(allModules);
        for (const req of reqs) {
            const scopedKey = `${structName}/${req}`;
            if (allModules.has(scopedKey)) {
                resolvedSources.set(req, allModules.get(scopedKey)!);
            }
        }
        return buildModuleApi(resolvedSources, reqs);
    };

    for (const s of ordered) {
        // Map of local sort name / relative path -> canonical sort name in S
        // e.g. "Vertex" -> "doublecategory.Vertex"
        // "horizontal.Edge" -> "doublecategory.horizontal.Edge"
        const sortResolutionMap = new Map<string, string>();

        // 1. First register own declared sorts of S
        const pendingSorts: Array<{
            canonicalName: string;
            localName: string;
            decl: NonNullable<StructureDefinition['sorts']>[number];
        }> = [];

        for (const decl of (s.sorts ?? [])) {
            const canonicalName = structureSortName(s.name, decl.name);
            sortResolutionMap.set(decl.name, canonicalName);
            pendingSorts.push({ canonicalName, localName: decl.name, decl });
        }

        // 2. Resolve substructures and build remapping
        interface PendingSubSort {
            canonicalName: string;
            localName: string;
            subKey: string;
            sourceSort: SortDefinition;
            remappedDeps: Record<string, string>;
        }
        const pendingSubSorts: PendingSubSort[] = [];

        if (s.substructures) {
            for (const [subKey, subDecl] of Object.entries(s.substructures)) {
                const targetStructName = subDecl.structure;
                const remap = subDecl.remap ?? {};

                // Get all sorts of target structure currently in sortStore
                const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
                if (targetSorts.length === 0) {
                    // Target structure has no sorts yet or is not found
                    continue;
                }

                // Substructure sort mapping: targetSort.name -> resolvedName in S
                const subRemap = new Map<string, string>();
                for (const tSort of targetSorts) {
                    const tLocal = tSort.localName ?? tSort.name;
                    // Check if remapped directly (e.g. "Vertex": "Vertex")
                    const mappedLocal = remap[tLocal] ?? remap[tSort.name];
                    if (mappedLocal) {
                        const resolvedInS = sortResolutionMap.get(mappedLocal) ?? structureSortName(s.name, mappedLocal);
                        subRemap.set(tSort.name, resolvedInS);
                        subRemap.set(tLocal, resolvedInS);
                        subRemap.set(`${targetStructName}.${tLocal}`, resolvedInS);
                    } else {
                        const subCanonical = substructureSortName(s.name, subKey, tLocal);
                        const subLocal = `${subKey}.${tLocal}`;
                        subRemap.set(tSort.name, subCanonical);
                        subRemap.set(tLocal, subCanonical);
                        subRemap.set(`${targetStructName}.${tLocal}`, subCanonical);
                        sortResolutionMap.set(subLocal, subCanonical);
                    }
                }

                // For all target sorts not mapped to own sort of S, queue for materialization
                for (const tSort of targetSorts) {
                    const tLocal = tSort.localName ?? tSort.name;
                    if (remap[tLocal]) {
                        // Remapped to an own sort of S, so do not create a separate substructure sort
                        continue;
                    }
                    const canonicalName = subRemap.get(tSort.name)!;
                    const subLocal = `${subKey}.${tLocal}`;

                    // Remap dependencies
                    const remappedDeps: Record<string, string> = {};
                    for (const [depKey, depSort] of Object.entries(tSort.dependencies)) {
                        remappedDeps[depKey] = subRemap.get(depSort) ?? depSort;
                    }

                    pendingSubSorts.push({
                        canonicalName,
                        localName: subLocal,
                        subKey,
                        sourceSort: tSort,
                        remappedDeps
                    });
                }
            }
        }

        // Materialize own declared sorts in topological order
        const ownSortNames = new Set(pendingSorts.map(s => s.canonicalName));
        const ownSortByName = new Map(pendingSorts.map(s => [s.canonicalName, s]));
        const orderedOwnSorts = topologicalOrder(ownSortNames, name => {
            const item = ownSortByName.get(name);
            return item && item.decl.deps ? Object.values(item.decl.deps)
                .map(d => sortResolutionMap.get(d) ?? d)
                .filter(dep => ownSortNames.has(dep)) : [];
        }).map(name => ownSortByName.get(name)!);

        for (const item of orderedOwnSorts) {
            const { canonicalName, localName, decl } = item;
            allMaterializedSortNames.add(canonicalName);

            let attributes: Record<string, AttributeType> = decl.data ? JSON.parse(JSON.stringify(decl.data)) : {};
            let dependencies: Record<string, string> = {};
            let equations: string[] = decl.equations ? [...decl.equations] : [];
            let drawFunction: (data: any, context: any) => any = () => null;
            let initContext: ((context: any) => void) | undefined = undefined;
            let sortSource = undefined;

            if (decl.copyOf) {
                // Lookup source sort
                const sourceDef = sortStore.getSort(decl.copyOf);
                if (sourceDef) {
                    attributes = { ...sourceDef.attributes, ...attributes };
                    if (sourceDef.source) {
                        sortSource = { drawBody: sourceDef.source.drawBody, requires: [...sourceDef.source.requires] };
                        drawFunction = sourceDef.drawFunction;
                        initContext = sourceDef.initContext;
                    }
                    if (equations.length === 0) {
                        equations = sourceDef.equations.map(eq => eq.raw);
                    }
                    // Inherit dependencies if not explicitly specified
                    if (!decl.deps) {
                        for (const [depKey, depSort] of Object.entries(sourceDef.dependencies)) {
                            // If depSort matches a local sort in S, resolve it
                            const parsed = tParseSortName(depSort);
                            const targetLocal = parsed ? parsed.localName : depSort;
                            dependencies[depKey] = sortResolutionMap.get(targetLocal) ?? depSort;
                        }
                    }
                }
            }

            if (decl.deps) {
                for (const [depKey, depSort] of Object.entries(decl.deps)) {
                    dependencies[depKey] = sortResolutionMap.get(depSort) ?? (sortStore.getSort(depSort)?.name ?? depSort);
                }
            }

            // Check for custom draw body for S/localName
            const customBodyKey = `${s.name}/${localName}`;
            const customBody = options.sortSources?.get(customBodyKey) ?? options.sortSources?.get(`${s.name}/${decl.name}`);
            if (customBody) {
                const api = getModuleApiForStructure(s.name, customBody);
                drawFunction = compileDrawFunction(customBody, api);
                initContext = undefined;
                sortSource = { drawBody: customBody, requires: parseRequires(customBody) };
            }

            const existing = sortStore.getSort(canonicalName);
            if (existing && existing.name === canonicalName) {
                existing.dependencies = dependencies;
                existing.attributes = attributes;
                // Preserve an existing draw implementation when the structure declaration
                // doesn't supply a draw body (e.g. built-in/default sorts loaded without
                // embedded JS in an HRX). Only explicit custom bodies/copyOf sources override it.
                if (customBody || sortSource) {
                    existing.drawFunction = drawFunction;
                    existing.initContext = initContext;
                }
                existing.structure = s.name;
                existing.localName = localName;
                if (decl.copyOf) existing.copyOf = decl.copyOf;
                if (sortSource) existing.source = sortSource;
                sortStore.setSortEquations(canonicalName, equations);
            } else {
                sortStore.newSort(
                    canonicalName,
                    dependencies,
                    attributes,
                    drawFunction,
                    initContext,
                    equations
                );
                const created = sortStore.getSort(canonicalName)!;
                created.structure = s.name;
                created.localName = localName;
                if (decl.copyOf) created.copyOf = decl.copyOf;
                if (sortSource) created.source = sortSource;
            }
        }

        // Materialize pending substructure sorts in topological order
        const subSortNames = new Set(pendingSubSorts.map(s => s.canonicalName));
        const subSortByName = new Map(pendingSubSorts.map(s => [s.canonicalName, s]));
        const orderedSubSorts = topologicalOrder(subSortNames, name => {
            const item = subSortByName.get(name);
            return item ? Object.values(item.remappedDeps).filter(dep => subSortNames.has(dep)) : [];
        }).map(name => subSortByName.get(name)!);

        for (const subItem of orderedSubSorts) {
            const { canonicalName, localName, subKey, sourceSort, remappedDeps } = subItem;
            allMaterializedSortNames.add(canonicalName);

            let drawFunction = sourceSort.drawFunction;
            let initContext = sourceSort.initContext;
            let sortSource = sourceSort.source
                ? { drawBody: sourceSort.source.drawBody, requires: [...sourceSort.source.requires] }
                : undefined;

            // Check custom draw body override e.g. <struct>/<subKey>.<localSort>
            const customBodyKey = `${s.name}/${localName}`;
            const customBody = options.sortSources?.get(customBodyKey);
            if (customBody) {
                const api = getModuleApiForStructure(s.name, customBody);
                drawFunction = compileDrawFunction(customBody, api);
                initContext = undefined;
                sortSource = { drawBody: customBody, requires: parseRequires(customBody) };
            }

            const existing = sortStore.getSort(canonicalName);
            if (existing && existing.name === canonicalName) {
                existing.dependencies = remappedDeps;
                existing.attributes = JSON.parse(JSON.stringify(sourceSort.attributes));
                existing.drawFunction = drawFunction;
                if (customBody || sortSource) {
                    existing.initContext = initContext;
                }
                existing.structure = s.name;
                existing.localName = localName;
                existing.substructurePath = [subKey];
                existing.substructureSource = { structure: sourceSort.structure ?? '', sort: sourceSort.name };
                existing.substructureOf = {
                    structure: s.name,
                    substructure: subKey,
                    source: sourceSort.localName ?? sourceSort.name
                };
                if (sortSource) existing.source = sortSource;
                sortStore.setSortEquations(canonicalName, sourceSort.equations.map(eq => eq.raw));
            } else {
                sortStore.newSort(
                    canonicalName,
                    remappedDeps,
                    JSON.parse(JSON.stringify(sourceSort.attributes)),
                    drawFunction,
                    initContext,
                    sourceSort.equations.map(eq => eq.raw)
                );
                const created = sortStore.getSort(canonicalName)!;
                created.structure = s.name;
                created.localName = localName;
                created.substructurePath = [subKey];
                created.substructureSource = { structure: sourceSort.structure ?? '', sort: sourceSort.name };
                created.substructureOf = {
                    structure: s.name,
                    substructure: subKey,
                    source: sourceSort.localName ?? sourceSort.name
                };
                if (sortSource) created.source = sortSource;
            }
        }
    }

    // Clean up sorts that belong to a structure but are no longer in allMaterializedSortNames or active structures
    const activeStructureNames = new Set(structures.map(s => s.name));
    for (const def of sortStore.getAllSorts()) {
        if (def.structure && (!activeStructureNames.has(def.structure) || !allMaterializedSortNames.has(def.name))) {
            if (!options.isSortInUse || !options.isSortInUse(def.name)) {
                sortStore.removeSort(def.name);
            }
        }
    }
}

function tParseSortName(fullName: string): { structure: string; localName: string } | null {
    if (fullName === 'Equality') return null;
    const parts = fullName.split('.');
    if (parts.length >= 2) {
        return { structure: parts[0], localName: parts.slice(1).join('.') };
    }
    return null;
}
