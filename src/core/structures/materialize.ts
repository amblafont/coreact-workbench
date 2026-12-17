import type { AttributeType, SortDefinition, SortStore, ChainSortDecl } from '../sorts';
import { deriveChainAttributes } from '../sorts';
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
                    if (sub.structure && sub.structure !== name && structMap.has(sub.structure)) {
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
                    if (sortDecl.chain && sortDecl.chain.content.includes('.')) {
                        const targetStruct = sortDecl.chain.content.split('.')[0];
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

        // 1. Register own declared sort names first (for remap/dependency resolution).
        const ownDecls: Array<{
            canonicalName: string;
            localName: string;
            decl: NonNullable<StructureDefinition['sorts']>[number];
        }> = [];

        for (const decl of (s.sorts ?? [])) {
            const canonicalName = structureSortName(s.name, decl.name);
            sortResolutionMap.set(decl.name, canonicalName);
            ownDecls.push({ canonicalName, localName: decl.name, decl });
        }

        // 2. Pre-register all substructure sort names/remaps (no sort creation yet),
        // so own sorts may depend on displayed/normal substructure sorts.
        const subSortResolutionByKey = new Map<string, Map<string, string>>();

        const buildSubRemap = (subKey: string, targetStructName: string, remap: Record<string, string>): Map<string, string> => {
            const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
            const subRemap = new Map<string, string>();
            for (const tSort of targetSorts) {
                const tLocal = tSort.localName ?? tSort.name;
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
            subSortResolutionByKey.set(subKey, subRemap);
            return subRemap;
        };

        const registerDisplayedRemap = (subKey: string, targetStructName: string): Map<string, string> => {
            const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
            const liftedRemap = new Map<string, string>();
            for (const tSort of targetSorts) {
                const tLocal = tSort.localName ?? tSort.name;
                const subCanonical = substructureSortName(s.name, subKey, tLocal);
                const subLocal = `${subKey}.${tLocal}`;
                liftedRemap.set(tSort.name, subCanonical);
                liftedRemap.set(tLocal, subCanonical);
                liftedRemap.set(`${targetStructName}.${tLocal}`, subCanonical);
                sortResolutionMap.set(subLocal, subCanonical);
            }
            subSortResolutionByKey.set(subKey, liftedRemap);
            return liftedRemap;
        };

        const ensureBaseRemap = (baseKey: string, stack: string[] = []): Map<string, string> => {
            if (stack.includes(baseKey)) {
                const cycle = [...stack, baseKey].join(' -> ');
                throw new Error(`Consistency Check Failed: Cyclic displayed substructure dependency detected in structure '${s.name}': ${cycle}.`);
            }
            const existing = subSortResolutionByKey.get(baseKey);
            if (existing) return existing;
            const baseDecl = s.substructures?.[baseKey];
            if (!baseDecl) {
                throw new Error(`Consistency Check Failed: Displayed substructure base '${baseKey}' is missing in structure '${s.name}'.`);
            }
            if (!baseDecl.displayedOver) {
                return buildSubRemap(baseKey, baseDecl.structure!, baseDecl.remap ?? {});
            }
            // Displayed-over-displayed: ensure its base, then register lifted names for this base.
            ensureBaseRemap(baseDecl.displayedOver, [...stack, baseKey]);
            const targetStructName = baseDecl.structure!;
            const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
            if (targetSorts.length === 0) {
                throw new Error(`Consistency Check Failed: Displayed substructure '${baseKey}' in structure '${s.name}' cannot be materialized because target structure '${targetStructName}' has no sorts.`);
            }
            return registerDisplayedRemap(baseKey, targetStructName);
        };

        if (s.substructures) {
            for (const [subKey, subDecl] of Object.entries(s.substructures)) {
                if (subDecl.displayedOver) {
                    const targetStructName = subDecl.structure!;
                    const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
                    if (targetSorts.length === 0) {
                        throw new Error(`Consistency Check Failed: Displayed substructure '${subKey}' in structure '${s.name}' cannot be materialized because target structure '${targetStructName}' has no sorts.`);
                    }
                    // Validate base exists early and register its remap/names recursively.
                    ensureBaseRemap(subDecl.displayedOver);
                    registerDisplayedRemap(subKey, targetStructName);
                } else {
                    const targetStructName = subDecl.structure!;
                    const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
                    if (targetSorts.length === 0) {
                        continue;
                    }
                    buildSubRemap(subKey, targetStructName, subDecl.remap ?? {});
                }
            }
        }

        // 3. Collect pending create/update items (own + substructures), then materialize in one topo pass.
        type PendingItem =
            | {
                kind: 'own';
                canonicalName: string;
                localName: string;
                dependencies: Record<string, string>;
                attributes: Record<string, AttributeType>;
                equations: string[];
                drawFunction: (data: any, context: any) => any;
                initContext: ((context: any) => void) | undefined;
                sortSource: { drawBody: string; requires: string[] } | undefined;
                copyOf?: string;
                chain?: ChainSortDecl;
                topoDeps?: string[];
            }
            | {
                kind: 'sub';
                canonicalName: string;
                localName: string;
                subKey: string;
                sourceSort: SortDefinition;
                remappedDeps: Record<string, string>;
                equations?: string[];
                displayedOver?: string;
                chain?: ChainSortDecl;
                chainAttributes?: Record<string, AttributeType>;
                topoDeps?: string[];
            };

        const pendingItems: PendingItem[] = [];

        for (const item of ownDecls) {
            const { canonicalName, localName, decl } = item;
            let attributes: Record<string, AttributeType> = decl.data ? JSON.parse(JSON.stringify(decl.data)) : {};
            let dependencies: Record<string, string> = {};
            let equations: string[] = decl.equations ? [...decl.equations] : [];
            let drawFunction: (data: any, context: any) => any = () => null;
            let initContext: ((context: any) => void) | undefined = undefined;
            let sortSource: { drawBody: string; requires: string[] } | undefined = undefined;
            let chainDecl: ChainSortDecl | undefined = decl.chain
                ? {
                    contentSortName: sortResolutionMap.get(decl.chain.content) ?? (sortStore.getSort(decl.chain.content)?.name ?? decl.chain.content),
                    leftDepKey: decl.chain.left,
                    rightDepKey: decl.chain.right
                }
                : undefined;

            if (decl.copyOf) {
                const sourceDef = sortStore.getSort(decl.copyOf);
                if (sourceDef) {
                    attributes = { ...sourceDef.attributes, ...attributes };
                    if (sourceDef.chain && !chainDecl) {
                        const parsed = tParseSortName(sourceDef.chain.contentSortName);
                        const targetLocal = parsed ? parsed.localName : sourceDef.chain.contentSortName;
                        chainDecl = {
                            contentSortName: sortResolutionMap.get(targetLocal) ?? sourceDef.chain.contentSortName,
                            leftDepKey: sourceDef.chain.leftDepKey,
                            rightDepKey: sourceDef.chain.rightDepKey
                        };
                    }
                    if (sourceDef.source) {
                        sortSource = { drawBody: sourceDef.source.drawBody, requires: [...sourceDef.source.requires] };
                        drawFunction = sourceDef.drawFunction;
                        initContext = sourceDef.initContext;
                    }
                    if (equations.length === 0) {
                        equations = sourceDef.equations.map(eq => eq.raw);
                    }
                    if (!decl.deps) {
                        for (const [depKey, depSort] of Object.entries(sourceDef.dependencies)) {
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

            const customBodyKey = `${s.name}/${localName}`;
            const customBody = options.sortSources?.get(customBodyKey) ?? options.sortSources?.get(`${s.name}/${decl.name}`);
            if (customBody) {
                const api = getModuleApiForStructure(s.name, customBody);
                drawFunction = compileDrawFunction(customBody, api);
                initContext = undefined;
                sortSource = { drawBody: customBody, requires: parseRequires(customBody) };
            }

            if (chainDecl) equations = [];

            pendingItems.push({
                kind: 'own',
                canonicalName,
                localName,
                dependencies,
                attributes,
                equations,
                drawFunction,
                initContext,
                sortSource,
                copyOf: decl.copyOf,
                chain: chainDecl,
                topoDeps: chainDecl
                    ? [...new Set([...Object.values(dependencies), chainDecl.contentSortName])]
                    : undefined
            });
        }

        if (s.substructures) {
            for (const [subKey, subDecl] of Object.entries(s.substructures)) {
                const targetStructName = subDecl.structure!;
                const targetSorts = sortStore.getAllSorts().filter(def => def.structure === targetStructName);
                if (targetSorts.length === 0) {
                    continue;
                }

                if (!subDecl.displayedOver) {
                    const remap = subDecl.remap ?? {};
                    const subRemap = subSortResolutionByKey.get(subKey) ?? buildSubRemap(subKey, targetStructName, remap);
                    for (const tSort of targetSorts) {
                        const tLocal = tSort.localName ?? tSort.name;
                        if (remap[tLocal] ?? remap[tSort.name]) {
                            continue;
                        }
                        const canonicalName = subRemap.get(tSort.name)!;
                        const remappedDeps: Record<string, string> = {};
                        for (const [depKey, depSort] of Object.entries(tSort.dependencies)) {
                            remappedDeps[depKey] = subRemap.get(depSort) ?? sortResolutionMap.get(depSort) ?? depSort;
                        }
                        let subChain: ChainSortDecl | undefined;
                        let subTopoDeps: string[] | undefined;
                        if (tSort.chain) {
                            const remappedContent = subRemap.get(tSort.chain.contentSortName) ?? sortResolutionMap.get(tSort.chain.contentSortName) ?? tSort.chain.contentSortName;
                            subChain = {
                                contentSortName: remappedContent,
                                leftDepKey: tSort.chain.leftDepKey,
                                rightDepKey: tSort.chain.rightDepKey
                            };
                            subTopoDeps = [...new Set([...Object.values(remappedDeps), remappedContent])];
                        }
                        pendingItems.push({
                            kind: 'sub',
                            canonicalName,
                            localName: `${subKey}.${tLocal}`,
                            subKey,
                            sourceSort: tSort,
                            remappedDeps,
                            chain: subChain,
                            topoDeps: subTopoDeps
                        });
                    }
                } else {
                    const baseKey = subDecl.displayedOver;
                    const baseRemap = ensureBaseRemap(baseKey);
                    const liftedRemap = subSortResolutionByKey.get(subKey) ?? registerDisplayedRemap(subKey, targetStructName);
                    for (const tSort of targetSorts) {
                        const tLocal = tSort.localName ?? tSort.name;
                        const canonicalName = liftedRemap.get(tSort.name)!;
                        const baseSortName = baseRemap.get(tSort.name) ?? baseRemap.get(tLocal);
                        if (!baseSortName) {
                            throw new Error(`Consistency Check Failed: Displayed substructure '${subKey}' in structure '${s.name}' cannot resolve base sort for '${tLocal}' over '${baseKey}'.`);
                        }
                        if (Object.prototype.hasOwnProperty.call(tSort.dependencies, baseKey)) {
                            throw new Error(`Consistency Check Failed: Cannot display sort '${tSort.name}' over '${baseKey}' in structure '${s.name}' because it already has a dependency named '${baseKey}'.`);
                        }

                        const remappedDeps: Record<string, string> = {};
                        for (const [depKey, depSort] of Object.entries(tSort.dependencies)) {
                            remappedDeps[depKey] = liftedRemap.get(depSort) ?? sortResolutionMap.get(depSort) ?? depSort;
                        }
                        remappedDeps[baseKey] = baseSortName;

                        const equations = tSort.equations.map(eq => eq.raw);
                        for (const depKey of Object.keys(tSort.dependencies)) {
                            equations.push(`${baseKey}.${depKey} = ${depKey}.${baseKey}`);
                        }

                        pendingItems.push({
                            kind: 'sub',
                            canonicalName,
                            localName: `${subKey}.${tLocal}`,
                            subKey,
                            sourceSort: tSort,
                            remappedDeps,
                            equations,
                            displayedOver: baseKey
                        });
                    }
                }
            }
        }

        const pendingNames = new Set(pendingItems.map(i => i.canonicalName));
        const pendingByName = new Map(pendingItems.map(i => [i.canonicalName, i]));
        let orderedPending: PendingItem[];
        try {
            orderedPending = topologicalOrder(pendingNames, name => {
                const item = pendingByName.get(name);
                if (!item) return [];
                const deps = item.topoDeps ?? (item.kind === 'own' ? Object.values(item.dependencies) : Object.values(item.remappedDeps));
                return deps.filter(dep => pendingNames.has(dep));
            }).map(name => pendingByName.get(name)!);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const match = msg.match(/among:\s*(.+)$/);
            const stuck = (match ? match[1] : Array.from(pendingNames).join(', ')).replace(/\.+$/, '');
            throw new Error(`Consistency Check Failed: Cyclic or unresolved sort dependencies in structure '${s.name}' among: ${stuck}.`);
        }

        for (const item of orderedPending) {
            allMaterializedSortNames.add(item.canonicalName);
            if (item.chain) {
                const contentDef = sortStore.getSort(item.chain.contentSortName);
                if (!contentDef) {
                    throw new Error(`Consistency Check Failed: Content sort '${item.chain.contentSortName}' for chain sort '${item.canonicalName}' is not defined.`);
                }
                const leftSort = contentDef.dependencies[item.chain.leftDepKey];
                const rightSort = contentDef.dependencies[item.chain.rightDepKey];
                if (!leftSort || !rightSort) {
                    throw new Error(`Consistency Check Failed: Content sort '${item.chain.contentSortName}' is missing dependency '${!leftSort ? item.chain.leftDepKey : item.chain.rightDepKey}' required by chain sort '${item.canonicalName}'.`);
                }
                if (leftSort !== rightSort) {
                    throw new Error(`Consistency Check Failed: Chain sort '${item.canonicalName}' requires content dependencies '${item.chain.leftDepKey}' and '${item.chain.rightDepKey}' to have the same extremal sort, got '${leftSort}' and '${rightSort}'.`);
                }
                // Chain sorts do not declare `data`; their fields come from the
                // resolved content sort (after substructure remapping).
                const chainAttributes = deriveChainAttributes(contentDef, {
                    chainSortName: item.canonicalName,
                    contentSortName: item.chain.contentSortName,
                    extremalSortName: leftSort,
                    leftDepKey: item.chain.leftDepKey,
                    rightDepKey: item.chain.rightDepKey
                });
                if (item.kind === 'own') {
                    item.dependencies = { left: leftSort, right: rightSort };
                    item.attributes = chainAttributes;
                } else {
                    item.remappedDeps = { left: leftSort, right: rightSort };
                    item.chainAttributes = chainAttributes;
                }
            }

            if (item.kind === 'own') {
                const existing = sortStore.getSort(item.canonicalName);
                if (existing && existing.name === item.canonicalName) {
                    existing.dependencies = item.dependencies;
                    existing.attributes = item.attributes;
                    if (item.sortSource) {
                        existing.drawFunction = item.drawFunction;
                        existing.initContext = item.initContext;
                    }
                    existing.structure = s.name;
                    existing.localName = item.localName;
                    if (item.copyOf) existing.copyOf = item.copyOf;
                    if (item.sortSource) existing.source = item.sortSource;
                    sortStore.setSortEquations(item.canonicalName, item.equations);
                    if (item.chain) sortStore.setSortChain(item.canonicalName, item.chain);
                } else {
                    sortStore.newSort(
                        item.canonicalName,
                        item.dependencies,
                        item.attributes,
                        item.drawFunction,
                        item.initContext,
                        item.equations,
                        item.chain
                    );
                    const created = sortStore.getSort(item.canonicalName)!;
                    created.structure = s.name;
                    created.localName = item.localName;
                    if (item.copyOf) created.copyOf = item.copyOf;
                    if (item.sortSource) created.source = item.sortSource;
                }
            } else {
                let drawFunction = item.sourceSort.drawFunction;
                let initContext = item.sourceSort.initContext;
                let sortSource = item.sourceSort.source
                    ? { drawBody: item.sourceSort.source.drawBody, requires: [...item.sourceSort.source.requires] }
                    : undefined;

                // Check custom draw body override e.g. <struct>/<subKey>.<localSort>
                const customBodyKey = `${s.name}/${item.localName}`;
                const customBody = options.sortSources?.get(customBodyKey);
                if (customBody) {
                    const api = getModuleApiForStructure(s.name, customBody);
                    drawFunction = compileDrawFunction(customBody, api);
                    initContext = undefined;
                    sortSource = { drawBody: customBody, requires: parseRequires(customBody) };
                }

                const finalEquations = item.equations ?? item.sourceSort.equations.map(eq => eq.raw);
                const existing = sortStore.getSort(item.canonicalName);
                if (existing && existing.name === item.canonicalName) {
                    existing.dependencies = item.remappedDeps;
                    existing.attributes = item.chainAttributes
                        ? item.chainAttributes
                        : JSON.parse(JSON.stringify(item.sourceSort.attributes));
                    existing.drawFunction = drawFunction;
                    if (customBody || sortSource) {
                        existing.initContext = initContext;
                    }
                    existing.structure = s.name;
                    existing.localName = item.localName;
                    existing.substructurePath = [item.subKey];
                    existing.substructureSource = { structure: item.sourceSort.structure ?? '', sort: item.sourceSort.name };
                    existing.substructureOf = {
                        structure: s.name,
                        substructure: item.subKey,
                        source: item.sourceSort.localName ?? item.sourceSort.name
                    };
                    if (sortSource) existing.source = sortSource;
                    sortStore.setSortEquations(item.canonicalName, finalEquations);
                    if (item.chain) sortStore.setSortChain(item.canonicalName, item.chain);
                } else {
                    sortStore.newSort(
                        item.canonicalName,
                        item.remappedDeps,
                        item.chainAttributes ?? JSON.parse(JSON.stringify(item.sourceSort.attributes)),
                        drawFunction,
                        initContext,
                        finalEquations,
                        item.chain
                    );
                    const created = sortStore.getSort(item.canonicalName)!;
                    created.structure = s.name;
                    created.localName = item.localName;
                    created.substructurePath = [item.subKey];
                    created.substructureSource = { structure: item.sourceSort.structure ?? '', sort: item.sourceSort.name };
                    created.substructureOf = {
                        structure: s.name,
                        substructure: item.subKey,
                        source: item.sourceSort.localName ?? item.sourceSort.name
                    };
                    if (sortSource) created.source = sortSource;
                }
                void item.displayedOver;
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

    // Content sorts may have been updated from another structure/import; make
    // sure every chain sort still exposes its content sort's current fields.
    sortStore.resyncChainAttributes();
}

function tParseSortName(fullName: string): { structure: string; localName: string } | null {
    if (fullName === 'Equality') return null;
    const parts = fullName.split('.');
    if (parts.length >= 2) {
        return { structure: parts[0], localName: parts.slice(1).join('.') };
    }
    return null;
}
