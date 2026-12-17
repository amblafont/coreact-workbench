import type {
    DrawingStore,
    SavedDrawing,
    SortStore,
    StructureDefinition,
    StructureSubstructures,
    StructureSortDecl
} from '../index.svelte.ts';
import { parseHrx } from './codec';
import {
    parseRequires
} from './moduleRuntime';
import {
    parseStructureRecords,
    relativeSectionPaths,
    parseJsonSection,
    importedDrawingList,
    parseEquationPaths,
    canonicalizePaths,
    equationClasses,
    classesEqual,
    classesAreWeaker,
    canonicalizeSavedDrawingForStructure,
    stable
} from './parse';
import { materializeStructures } from '../core/structures';
import { deriveChainAttributes } from '../core/sorts';

function collectSubstructureSortAliases(
    structures: StructureDefinition[],
    sortStore?: SortStore
): Map<string, string> {
    const aliases = new Map<string, string>();
    const structuresByName = new Map(structures.map(s => [s.name, s]));
    for (const st of structures) {
        for (const [alias, canonical] of collectSubstructureSortAliasesForStructure(st, structuresByName, sortStore)) {
            aliases.set(alias, canonical);
        }
    }
    return aliases;
}

function collectSubstructureSortAliasesForStructure(
    st: StructureDefinition,
    structuresByName: Map<string, StructureDefinition>,
    sortStore?: SortStore
): Map<string, string> {
    const aliases = new Map<string, string>();
    if (!st.substructures) return aliases;
    for (const [subKey, subDecl] of Object.entries(st.substructures)) {
        const targetStructName = subDecl.structure;
        if (!targetStructName) continue;
        const localNames = new Set<string>();
        const target = structuresByName.get(targetStructName);
        if (target?.sorts) {
            for (const sDecl of target.sorts) localNames.add(sDecl.name);
        }
        if (sortStore) {
            for (const def of sortStore.getAllSorts()) {
                if (def.structure === targetStructName) {
                    localNames.add(def.localName ?? def.name);
                }
            }
        }
        for (const localName of localNames) {
            const canonical = `${st.name}.${subKey}.${localName}`;
            aliases.set(`${subKey}.${localName}`, canonical);
            aliases.set(`${st.name}.${subKey}.${localName}`, canonical);
        }
    }
    return aliases;
}

export interface HrxLoadOptions {
    resolveDrawingConflict?: (
        name: string,
        existing: SavedDrawing,
        imported: SavedDrawing
    ) => 'keepExisting' | 'keepImported';
    resolveSortEquationConflict?: (
        name: string,
        existingEquations: string[],
        importedEquations: string[]
    ) => boolean;
}

export interface HrxLoadResult {
    sortsAdded: string[];
    sortsKept: string[];
    sortsKeptWithExistingEquations: string[];
    modulesAdded: string[];
    structuresAdded: string[];
    structuresReplaced: string[];
    structuresKept: string[];
    drawings: Array<{ name: string; requestedName: string; action: 'added' | 'renamed' | 'kept' | 'replaced' }>;
}

export interface HrxSortPreview {
    name: string;
    structureName?: string;
    localName?: string;
    kind: 'new' | 'existing';
    decision: 'add' | 'skip';
    keepEquations: boolean;
    replaceDrawFunctions: boolean;
    equationsEqual: boolean;
    drawFunctionsEqual: boolean;
    deps: string[];
    equations: string[];
    existingEquations?: string[];
    weakerEquations: boolean;
    error?: string;
}

export interface HrxDrawingPreview {
    requestedName: string;
    name: string;
    structureName?: string;
    kind: 'new' | 'existing';
    decision: 'add' | 'skip' | 'replace' | 'rename';
    renameTo: string;
    sortNames: string[];
    isRule: boolean;
    isAxiom?: boolean;
    collision: 'new' | 'duplicate' | 'dataOnly' | 'structural' | 'proofOnly';
    proofDiffers: boolean;
    traceDiffers: boolean;
    useImportedProof: boolean;
    rawDrawing: unknown;
    error?: string;
}

export interface HrxStructurePreview {
    name: string;
    substructures?: StructureSubstructures;
    sorts?: StructureSortDecl[];
    structure: StructureDefinition;
    action: 'add' | 'replace' | 'keep';
    error?: string;
}

export interface HrxImportPlan {
    sorts: HrxSortPreview[];
    drawings: HrxDrawingPreview[];
    structures: HrxStructurePreview[];
    modulesAdded: string[];
    structureModulesAdded: Array<{ structure: string; name: string }>;
    errors: string[];
}

export interface HrxAnalyseOptions {
    ui?: boolean;
    resolveSortEquationConflict?: HrxLoadOptions['resolveSortEquationConflict'];
    resolveDrawingConflict?: HrxLoadOptions['resolveDrawingConflict'];
}

export interface HrxPlanValidation {
    hasErrors: boolean;
    sortErrors: string[];
    drawingErrors: string[];
    structureErrors: string[];
    generalErrors: string[];
}

function firstPlanError(plan: HrxImportPlan, validation: HrxPlanValidation): string {
    return plan.errors[0] ||
        plan.sorts.find(row => !!row.error)?.error ||
        plan.drawings.find(row => !!row.error)?.error ||
        validation.sortErrors.find(Boolean) ||
        validation.drawingErrors.find(Boolean) ||
        validation.structureErrors.find(Boolean) ||
        'Consistency Check Failed: Invalid HRX archive.';
}

export function analyseHrxArchive(
    text: string,
    sortStore: SortStore,
    drawingStore: DrawingStore,
    options: HrxAnalyseOptions = {}
): HrxImportPlan {
    const uiMode = options.ui === true;
    const sections = parseHrx(text).sections;

    // 1. Structures
    const structuresJson = sections.get('structures.json');
    const structureRecords = structuresJson !== undefined ? parseStructureRecords(structuresJson) : [];

    // Structure declarations store same-structure dependencies locally (e.g.
    // `Triangle` rather than `category.Triangle`). Resolve them back to the
    // canonical sort-store names used by existing sort definitions. Local
    // names and substructure aliases win over cross-structure names, matching
    // materializeStructures.
    const declaredOwnSorts = new Map<string, Set<string>>();
    for (const record of structureRecords) {
        declaredOwnSorts.set(record.name, new Set((record.sorts ?? []).map(sort => sort.name)));
    }
    const structureRecordMap = new Map(structureRecords.map(record => [record.name, record]));
    const substructureAliasesByStructure = new Map<string, Map<string, string>>();
    for (const record of structureRecords) {
        substructureAliasesByStructure.set(
            record.name,
            collectSubstructureSortAliasesForStructure(record, structureRecordMap, sortStore)
        );
    }
    const canonicalDependencyName = (structureName: string, depName: string): string => {
        const localName = `${structureName}.${depName}`;
        if (sortStore.getSort(localName) || declaredOwnSorts.get(structureName)?.has(depName)) {
            return localName;
        }
        const alias = substructureAliasesByStructure.get(structureName)?.get(depName);
        if (alias) return alias;
        return sortStore.getSort(depName)?.name ?? depName;
    };

    // 2. Modules
    const existingModules = sortStore.getAllModuleSources();
    const modulesAdded: string[] = [];
    const structureModulesAdded: Array<{ structure: string; name: string }> = [];
    const generalErrors: string[] = [];

    // Global modules: js/<name>.js
    for (const path of relativeSectionPaths(sections, 'js/')) {
        const name = path.slice('js/'.length, -'.js'.length);
        const source = sections.get(path)!;
        const imported = { source, requires: parseRequires(source) };
        const existing = existingModules.get(name);
        if (existing) {
            if (stable(existing) !== stable(imported)) {
                generalErrors.push(`Consistency Check Failed: Conflicting HRX module '${name}'.`);
            }
            continue;
        }
        modulesAdded.push(name);
    }

    // Structure-scoped modules: <structure>/modules/<name>.js
    for (const path of sections.keys()) {
        if (path.includes('/modules/') && path.endsWith('.js')) {
            const parts = path.split('/modules/');
            const sName = parts[0];
            const mName = parts[1].slice(0, -'.js'.length);
            const source = sections.get(path)!;
            const imported = { source, requires: parseRequires(source) };
            const scopedKey = `${sName}/${mName}`;
            const existing = existingModules.get(scopedKey);
            if (existing && stable(existing) !== stable(imported)) {
                generalErrors.push(`Consistency Check Failed: Conflicting module '${scopedKey}'.`);
            }
            structureModulesAdded.push({ structure: sName, name: mName });
        }
    }

    // 3. Sort draw bodies: <structure>/<sort>.js
    const sortSources = new Map<string, string>();
    for (const path of sections.keys()) {
        if (path.endsWith('.js') && !path.startsWith('js/') && !path.includes('/modules/')) {
            const trimmed = path.slice(0, -'.js'.length);
            sortSources.set(trimmed, sections.get(path)!);
        }
    }

    // 4. Sort previews from structure declarations
    const sorts: HrxSortPreview[] = [];
    for (const st of structureRecords) {
        for (const sDecl of (st.sorts ?? [])) {
            const canonicalName = `${st.name}.${sDecl.name}`;
            const existing = sortStore.getSort(canonicalName);
            let deps = sDecl.deps
                ? Object.values(sDecl.deps).map(depName => canonicalDependencyName(st.name, depName))
                : [];
            if (sDecl.chain) {
                deps = [canonicalDependencyName(st.name, sDecl.chain.content)];
            }
            const equations = sDecl.equations ?? [];
            const body = sortSources.get(`${st.name}/${sDecl.name}`);

            const row: HrxSortPreview = {
                name: canonicalName,
                structureName: st.name,
                localName: sDecl.name,
                kind: existing ? 'existing' : 'new',
                decision: existing ? 'skip' : 'add',
                keepEquations: true,
                replaceDrawFunctions: false,
                equationsEqual: false,
                drawFunctionsEqual: false,
                deps,
                equations,
                weakerEquations: false
            };

            if (existing) {
                row.existingEquations = existing.equations.map(eq => eq.raw);
                row.drawFunctionsEqual = body === undefined || sortStore.getSortSource(canonicalName)?.drawBody === body;

                let expectedAttributes: Record<string, any> = sDecl.data ? { ...sDecl.data } : {};
                let expectedDeps: Record<string, string> = {};
                if (sDecl.copyOf) {
                    const sourceDef = sortStore.getSort(sDecl.copyOf);
                    if (sourceDef) {
                        expectedAttributes = { ...sourceDef.attributes, ...expectedAttributes };
                        if (!sDecl.deps) {
                            expectedDeps = { ...sourceDef.dependencies };
                        }
                    }
                }
                if (sDecl.deps) {
                    for (const [k, v] of Object.entries(sDecl.deps)) {
                        expectedDeps[k] = canonicalDependencyName(st.name, v);
                    }
                }
                if (sDecl.chain) {
                    if (!existing.chain) {
                        row.error = `Consistency Check Failed: Sort '${canonicalName}' already exists with different dependencies, data fields, or equations.`;
                    } else {
                        const contentName = canonicalDependencyName(st.name, sDecl.chain.content);
                        const contentDef = sortStore.getSort(contentName);
                        if (contentDef) {
                            const left = contentDef.dependencies[sDecl.chain.left];
                            const right = contentDef.dependencies[sDecl.chain.right];
                            expectedDeps = { left, right };
                            expectedAttributes = deriveChainAttributes(contentDef, existing.chain);
                        } else {
                            expectedDeps = { ...existing.dependencies };
                        }
                    }
                }

                if (stable(existing.dependencies) !== stable(expectedDeps) ||
                    stable(existing.attributes) !== stable(expectedAttributes)) {
                    row.error = `Consistency Check Failed: Sort '${canonicalName}' already exists with different dependencies, data fields, or equations.`;
                } else {
                    try {
                        const existingClasses = equationClasses(
                            canonicalizePaths(existing.equations.map(eq => eq.paths))
                        );
                        const importedClasses = equationClasses(parseEquationPaths(equations, canonicalName));
                        row.equationsEqual = classesEqual(existingClasses, importedClasses);
                        if (!row.equationsEqual) {
                            if (!classesAreWeaker(importedClasses, existingClasses)) {
                                row.error = `Consistency Check Failed: Sort '${canonicalName}' already exists with different dependencies, data fields, or equations.`;
                            } else {
                                row.weakerEquations = true;
                                if (options.resolveSortEquationConflict) {
                                    if (!options.resolveSortEquationConflict(canonicalName, row.existingEquations!, row.equations ?? [])) {
                                        row.error = `Import cancelled: sort '${canonicalName}' declares fewer equations than the existing sort.`;
                                    }
                                } else if (!uiMode) {
                                    row.error = `Import cancelled: sort '${canonicalName}' declares fewer equations than the existing sort.`;
                                }
                            }
                        }
                    } catch (err) {
                        row.error = (err as Error).message;
                    }
                }
            } else {
                try {
                    parseEquationPaths(equations, canonicalName);
                } catch (err) {
                    row.error = (err as Error).message;
                }
            }
            sorts.push(row);
        }
    }

    // 5. Drawings previews from <structure>/drawings.json sections.
    const drawings: HrxDrawingPreview[] = [];
    const reservedNames = new Set<string>();

    // Structures whose sorts are qualified in this archive. When no
    // structures.json is present the archive uses the flat legacy layout, so
    // per-structure drawing sections keep unqualified sort names.
    const knownStructureNames = new Set<string>(structureRecords.map(s => s.name));

    const inspectAndAddDrawing = (raw: unknown, structureName?: string) => {
        let canonicalized = raw;
        if (structureName && typeof raw === 'object' && raw !== null) {
            canonicalized = knownStructureNames.has(structureName)
                ? canonicalizeSavedDrawingForStructure(raw as SavedDrawing, structureName)
                : { ...(raw as SavedDrawing), structureName };
        }
        const fallbackName = `Drawing ${drawings.length + 1}`;
        const rawObj = canonicalized as Record<string, unknown>;
        const rawName = typeof rawObj?.name === 'string' && rawObj.name.trim() ? rawObj.name.trim() : fallbackName;

        try {
            const inspected = drawingStore.inspectDrawingImport(canonicalized, sortStore, reservedNames);
            const inWorkspace = drawingStore.getDrawing(inspected.requestedName) !== undefined;
            let decision: HrxDrawingPreview['decision'] = inWorkspace ? 'skip' : 'add';
            let useImportedProof = false;

            if (inWorkspace) {
                if (inspected.collision === 'duplicate') {
                    decision = 'skip';
                } else if (inspected.collision === 'structural') {
                    decision = uiMode ? 'skip' : 'rename';
                } else if (inspected.collision === 'proofOnly') {
                    useImportedProof = uiMode
                        ? !!(inspected.built.rocqProof && inspected.built.rocqProof.trim())
                        : !!options.resolveDrawingConflict && !!inspected.existing &&
                            options.resolveDrawingConflict(inspected.requestedName, inspected.existing, inspected.built) === 'keepImported';
                    decision = useImportedProof ? 'replace' : 'skip';
                } else if (inspected.collision === 'dataOnly' && options.resolveDrawingConflict && inspected.existing) {
                    decision = options.resolveDrawingConflict(inspected.requestedName, inspected.existing, inspected.built) === 'keepImported'
                        ? 'replace'
                        : 'skip';
                }
            }

            drawings.push({
                requestedName: inspected.requestedName,
                name: inspected.suggestedName,
                structureName,
                kind: inWorkspace ? 'existing' : 'new',
                decision,
                renameTo: inspected.suggestedName,
                sortNames: inspected.built.artefacts.map(a => a.sortName),
                isRule: inspected.built.isRule,
                isAxiom: inspected.built.isAxiom,
                collision: inspected.collision,
                proofDiffers: inspected.proofDiffers,
                traceDiffers: inspected.traceDiffers,
                useImportedProof,
                rawDrawing: canonicalized
            });
            reservedNames.add(inspected.requestedName);
            reservedNames.add(inspected.suggestedName);
        } catch (err) {
            drawings.push({
                requestedName: rawName,
                name: rawName,
                structureName,
                kind: drawingStore.getDrawing(rawName) ? 'existing' : 'new',
                decision: drawingStore.getDrawing(rawName) ? 'skip' : 'add',
                renameTo: rawName,
                sortNames: [],
                isRule: false,
                isAxiom: false,
                collision: 'new',
                proofDiffers: false,
                traceDiffers: false,
                useImportedProof: false,
                rawDrawing: canonicalized,
                error: (err as Error).message
            });
            reservedNames.add(rawName);
        }
    };

    // Find all <structure>/drawings.json
    for (const path of sections.keys()) {
        if (path.endsWith('/drawings.json')) {
            const sName = path.slice(0, -'/drawings.json'.length);
            const payload = parseJsonSection(sections.get(path)!, path);
            for (const d of importedDrawingList(payload)) {
                inspectAndAddDrawing(d, sName);
            }
        }
    }

    // 6. Structures preview
    const structures: HrxStructurePreview[] = structureRecords.map(record => {
        const existing = drawingStore.getStructure(record.name);
        const sameSub = !existing
            ? false
            : JSON.stringify(existing.substructures ?? {}) === JSON.stringify(record.substructures ?? {});
        const sameSorts = !existing
            ? false
            : JSON.stringify(existing.sorts ?? []) === JSON.stringify(record.sorts ?? []);
        return {
            name: record.name,
            substructures: record.substructures,
            sorts: record.sorts,
            structure: record,
            action: !existing ? 'add' : (sameSub && sameSorts) ? 'keep' : 'replace'
        };
    });

    return {
        sorts,
        drawings,
        structures,
        modulesAdded,
        structureModulesAdded,
        errors: generalErrors
    };
}

export function validateHrxPlan(
    plan: HrxImportPlan,
    sortStore: SortStore,
    drawingStore: DrawingStore
): HrxPlanValidation {
    const sortErrors = plan.sorts.map(() => '');
    const drawingErrors = plan.drawings.map(() => '');
    const structureErrors = plan.structures.map(() => '');

    const availableSorts = new Set(sortStore.getSortNames());
    availableSorts.add('Equality');
    const skippedNewSorts = new Set<string>();
    for (const row of plan.sorts) {
        if (row.decision === 'add' || (row.kind === 'existing' && !row.error)) {
            availableSorts.add(row.name);
            if (row.localName) availableSorts.add(row.localName);
        } else if (row.kind === 'new') {
            skippedNewSorts.add(row.name);
            if (row.localName) skippedNewSorts.add(row.localName);
        } else if (row.kind === 'existing' && row.error) {
            availableSorts.delete(row.name);
        }
    }

    // Available structures
    const availableStructures = new Set(drawingStore.getStructures().map(s => s.name));
    for (const st of plan.structures) {
        if (st.action !== 'keep' && !st.error) {
            availableStructures.add(st.name);
        }
    }

    // Active structures (in store or to add)
    const activeStructures: StructureDefinition[] = [];
    const planStructureMap = new Map(plan.structures.map(s => [s.name, s]));
    for (const st of drawingStore.getStructures()) {
        const inPlan = planStructureMap.get(st.name);
        if (!inPlan || inPlan.action === 'keep') {
            activeStructures.push(st);
        }
    }
    for (const s of plan.structures) {
        if (s.action !== 'keep' && !s.error) {
            activeStructures.push(s.structure);
        }
    }

    // Include substructure sorts from active/planned structures before validating
    // sort dependencies, so own sorts can depend on local aliases like total.Edge.
    for (const [alias, canonical] of collectSubstructureSortAliases(activeStructures, sortStore)) {
        availableSorts.add(alias);
        availableSorts.add(canonical);
    }

    for (const [index, row] of plan.sorts.entries()) {
        if (row.error || row.decision === 'skip') continue;
        for (const dep of row.deps) {
            if (skippedNewSorts.has(dep)) {
                sortErrors[index] = `Dependency sort '${dep}' is skipped.`;
            } else if (!availableSorts.has(dep) && !sortErrors[index]) {
                sortErrors[index] = `Dependency sort '${dep}' is not available.`;
            }
        }
    }

    for (const [index, stPreview] of plan.structures.entries()) {
        if (stPreview.action === 'keep') continue;
        const st = stPreview.structure;
        if (st.substructures) {
            for (const [subKey, subDecl] of Object.entries(st.substructures)) {
                if (subDecl.structure && !availableStructures.has(subDecl.structure)) {
                    structureErrors[index] = `Substructure '${subKey}' references structure '${subDecl.structure}' which is not available.`;
                    break;
                }
                if (subDecl.displayedOver && !st.substructures[subDecl.displayedOver]) {
                    structureErrors[index] = `Displayed substructure '${subKey}' refers to missing sibling substructure '${subDecl.displayedOver}'.`;
                    break;
                }
            }
        }
    }

    for (const [index, row] of plan.drawings.entries()) {
        if (row.error || row.decision === 'skip') continue;
        const target = row.decision === 'rename'
            ? row.renameTo.trim()
            : row.decision === 'replace'
                ? row.requestedName
                : row.name;
        if (!target) {
            drawingErrors[index] = 'Enter a name for the renamed drawing.';
            continue;
        }
        if ((row.decision === 'rename' || row.decision === 'add') && drawingStore.getDrawing(target)) {
            drawingErrors[index] = `A drawing named '${target}' already exists.`;
            continue;
        }
        for (const sortName of row.sortNames) {
            if (!availableSorts.has(sortName)) {
                drawingErrors[index] = `Sort '${sortName}' is not available; choose Add for it.`;
                break;
            }
        }
    }

    const hasErrors = plan.errors.length > 0 ||
        plan.sorts.some(r => !!r.error) ||
        plan.drawings.some(r => !!r.error) ||
        sortErrors.some(Boolean) ||
        drawingErrors.some(Boolean) ||
        structureErrors.some(Boolean);

    return {
        hasErrors,
        sortErrors,
        drawingErrors,
        structureErrors,
        generalErrors: plan.errors
    };
}

export function applyHrxImportPlan(
    text: string,
    plan: HrxImportPlan,
    sortStore: SortStore,
    drawingStore: DrawingStore
): HrxLoadResult {
    const validation = validateHrxPlan(plan, sortStore, drawingStore);
    if (validation.hasErrors) {
        throw new Error(firstPlanError(plan, validation));
    }

    const sections = parseHrx(text).sections;
    const structuresAdded: string[] = [];
    const structuresReplaced: string[] = [];
    const structuresKept: string[] = [];

    // 1. Modules
    for (const name of plan.modulesAdded) {
        const source = sections.get(`js/${name}.js`);
        if (source !== undefined) {
            sortStore.registerModuleSource(name, { source, requires: parseRequires(source) });
        }
    }
    for (const item of plan.structureModulesAdded) {
        const path = `${item.structure}/modules/${item.name}.js`;
        const source = sections.get(path);
        if (source !== undefined) {
            const scopedKey = `${item.structure}/${item.name}`;
            sortStore.registerModuleSource(scopedKey, { source, requires: parseRequires(source) });
        }
    }

    // 2. Structures
    const skippedSortNames = new Set(
        plan.sorts
            .filter(s => s.kind === 'new' && s.decision === 'skip')
            .map(s => s.name)
    );
    const keptEquationsBySort = new Map<string, string[]>();
    for (const row of plan.sorts) {
        if (row.kind === 'existing' && row.keepEquations && row.existingEquations) {
            keptEquationsBySort.set(row.name, row.existingEquations);
        }
    }

    const structuresToApply = plan.structures.filter(s => s.action !== 'keep').map(s => {
        const raw = s.structure;
        if (!raw.sorts) return raw;
        const keptSorts = raw.sorts.filter(sortDecl => {
            const canonical = `${raw.name}.${sortDecl.name}`;
            return !skippedSortNames.has(canonical);
        }).map(sortDecl => {
            const canonical = `${raw.name}.${sortDecl.name}`;
            const keptEqs = keptEquationsBySort.get(canonical);
            if (keptEqs && keptEqs.length > 0) {
                return { ...sortDecl, equations: keptEqs };
            }
            return sortDecl;
        });
        return {
            ...raw,
            sorts: keptSorts
        };
    });
    for (const st of structuresToApply) {
        const action = drawingStore.setStructure(st);
        if (action === 'added') structuresAdded.push(st.name);
        else if (action === 'replaced') structuresReplaced.push(st.name);
        else structuresKept.push(st.name);
    }
    for (const s of plan.structures.filter(s => s.action === 'keep')) {
        structuresKept.push(s.name);
    }

    // 3. Sort draw bodies
    const sortSources = new Map<string, string>();
    for (const path of sections.keys()) {
        if (path.endsWith('.js') && !path.startsWith('js/') && !path.includes('/modules/')) {
            const trimmed = path.slice(0, -'.js'.length);
            sortSources.set(trimmed, sections.get(path)!);
        }
    }

    // Do not replace draw functions for existing sorts unless explicitly chosen
    for (const row of plan.sorts) {
        if (row.kind === 'existing' && !row.replaceDrawFunctions) {
            if (row.structureName && row.localName) {
                sortSources.delete(`${row.structureName}/${row.localName}`);
            }
            sortSources.delete(row.name);
        }
    }

    // Materialize all structures and their sorts
    drawingStore.syncStructureSorts(sortStore);
    materializeStructures(drawingStore.getStructures(), sortStore, { sortSources });

    for (const row of plan.sorts) {
        if (row.kind === 'existing' && !row.keepEquations && !row.equationsEqual) {
            sortStore.setSortEquations(row.name, row.equations);
        }
    }

    const sortsAdded: string[] = plan.sorts.filter(s => s.kind === 'new' && s.decision === 'add').map(s => s.name);
    const sortsKept: string[] = plan.sorts.filter(s => s.kind === 'existing').map(s => s.name);
    const sortsKeptWithExistingEquations: string[] = plan.sorts.filter(s => s.kind === 'existing' && s.keepEquations && s.weakerEquations).map(s => s.name);

    // 4. Drawings
    const drawingsResult: HrxLoadResult['drawings'] = [];
    for (const row of plan.drawings) {
        if (row.decision === 'skip' || row.error) {
            drawingsResult.push({ name: row.name, requestedName: row.requestedName, action: 'kept' });
            continue;
        }

        if (row.kind === 'existing' && row.collision === 'proofOnly') {
            if (!row.useImportedProof) {
                drawingsResult.push({ name: row.name, requestedName: row.requestedName, action: 'kept' });
                continue;
            }
            const res = drawingStore.importSavedDrawingWithProofChoice(row.rawDrawing, sortStore, true);
            drawingsResult.push({ name: res.name, requestedName: row.requestedName, action: res.action });
            continue;
        }

        const res = drawingStore.importSavedDrawingWithDecision(row.rawDrawing, sortStore, {
            kind: row.decision,
            name: row.decision === 'add' ? row.name : row.renameTo.trim()
        });
        drawingsResult.push({ name: res.name, requestedName: row.requestedName, action: res.action });
    }

    return {
        sortsAdded,
        sortsKept,
        sortsKeptWithExistingEquations,
        modulesAdded: plan.modulesAdded,
        structuresAdded,
        structuresReplaced,
        structuresKept,
        drawings: drawingsResult
    };
}

export function loadHrxArchive(
    text: string,
    sortStore: SortStore,
    drawingStore: DrawingStore,
    options: HrxLoadOptions = {}
): HrxLoadResult {
    const plan = analyseHrxArchive(text, sortStore, drawingStore, {
        ui: false,
        resolveSortEquationConflict: options.resolveSortEquationConflict ?? (() => false),
        resolveDrawingConflict: options.resolveDrawingConflict
    });
    const validation = validateHrxPlan(plan, sortStore, drawingStore);
    if (validation.hasErrors) {
        throw new Error(firstPlanError(plan, validation));
    }
    return applyHrxImportPlan(text, plan, sortStore, drawingStore);
}
