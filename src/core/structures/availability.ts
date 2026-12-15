import type { SortStore } from '../sorts';
import { Drawing } from '../drawing.svelte.ts';
import type { DrawingStoreEntry } from '../drawingStore/types';
import { drawingToSavedDrawing, hydrateDrawing } from '../drawingStore/serialization';
import type { StructureDefinition, RuleInstanceRef, StructureAvailability } from './types';
import { substructureRuleName } from './naming';

export interface CatalogDrawingItem {
    name: string;
    displayName: string;
    localName: string;
    drawing: Drawing;
    sourceStructure: string;
    sourceDrawingName?: string;
    isSubstructure: boolean;
    substructurePath?: string[];
    parentName?: string;
    proved?: boolean;
    isRule: boolean;
    isFirstOrder: boolean;
    isReversible: boolean;
    isAxiom: boolean;
    isAdditionalAssumption: boolean;
}

export interface SubstructureCatalogNode {
    name: string;
    targetStructure: string;
    substructurePath: string[];
    axioms: CatalogDrawingItem[];
    additionalAssumptions: CatalogDrawingItem[];
    definitions: CatalogDrawingItem[];
    derived: CatalogDrawingItem[];
    other: CatalogDrawingItem[];
    substructures: SubstructureCatalogNode[];
}

export interface StructureCatalog {
    structureName: string;
    axioms: CatalogDrawingItem[];
    additionalAssumptions: CatalogDrawingItem[];
    definitions: CatalogDrawingItem[];
    derived: CatalogDrawingItem[];
    other: CatalogDrawingItem[];
    substructures: SubstructureCatalogNode[];
}

/**
 * Every catalog node exposes the same category buckets, which lets the
 * deductive closure walk the main structure and all substructures uniformly.
 */
interface CatalogCategoryNode {
    axioms: CatalogDrawingItem[];
    additionalAssumptions: CatalogDrawingItem[];
    definitions: CatalogDrawingItem[];
    derived: CatalogDrawingItem[];
    other: CatalogDrawingItem[];
    substructures: SubstructureCatalogNode[];
}

/** Check if a drawing is a definition: a reversible second-order rule. */
export function isDefinition(drawing: Drawing, isFirstOrder: boolean): boolean {
    return drawing.isRule && !isFirstOrder && drawing.isReversible;
}

/**
 * Build the full 5-category drawing catalog for a structure and its substructures.
 *
 * Besides the base categories (axioms, additional assumptions, definitions),
 * the catalog separates rules whose proof traces are justified by those base
 * rules (transitively) into the "derived" category.
 */
export function buildStructureCatalog(
    structure: StructureDefinition,
    getStructure: (name: string) => StructureDefinition | undefined,
    getAllDrawings: () => DrawingStoreEntry[],
    additionalAssumptions: Set<string>,
    checkIsFirstOrder: (d: Drawing) => boolean
): StructureCatalog {
    const drawingsByStructure = new Map<string, DrawingStoreEntry[]>();
    for (const entry of getAllDrawings()) {
        const sName = entry.structureName;
        let list = drawingsByStructure.get(sName);
        if (!list) {
            list = [];
            drawingsByStructure.set(sName, list);
        }
        list.push(entry);
    }

    const classify = (
        entry: DrawingStoreEntry,
        canonicalName: string,
        displayName: string,
        localName: string,
        isSubstructure: boolean,
        substructurePath?: string[],
        sourceStructure?: string
    ): CatalogDrawingItem => {
        const isFO = checkIsFirstOrder(entry.drawing);
        const isDef = isDefinition(entry.drawing, isFO);
        const isAx = !isDef && entry.drawing.isAxiom;
        const isAssump = !isDef && !isAx && additionalAssumptions.has(canonicalName);

        return {
            name: canonicalName,
            displayName,
            localName,
            drawing: entry.drawing,
            sourceStructure: sourceStructure ?? entry.structureName,
            sourceDrawingName: entry.name,
            isSubstructure,
            substructurePath,
            parentName: entry.parentName,
            proved: entry.proved,
            isRule: entry.drawing.isRule,
            isFirstOrder: isFO,
            isReversible: entry.drawing.isReversible,
            isAxiom: isAx,
            isAdditionalAssumption: isAssump
        };
    };

    const ownEntries = drawingsByStructure.get(structure.name) ?? [];
    const ownAxioms: CatalogDrawingItem[] = [];
    const ownAssumptions: CatalogDrawingItem[] = [];
    const ownDefinitions: CatalogDrawingItem[] = [];
    const ownOther: CatalogDrawingItem[] = [];

    for (const entry of ownEntries) {
        const item = classify(entry, entry.name, entry.localName ?? entry.name, entry.localName ?? entry.name, false);
        if (item.isAxiom) ownAxioms.push(item);
        else if (item.isAdditionalAssumption) ownAssumptions.push(item);
        else if (isDefinition(entry.drawing, item.isFirstOrder)) ownDefinitions.push(item);
        else ownOther.push(item);
    }

    const buildSubNode = (
        subKey: string,
        targetName: string,
        parentPath: string[],
        subDeclDisplayedOver?: string
    ): SubstructureCatalogNode => {
        const currentPath = [...parentPath, subKey];
        const targetDef = getStructure(targetName);
        const targetEntries = drawingsByStructure.get(targetName) ?? [];

        const axioms: CatalogDrawingItem[] = [];
        const additionalAssumptionsList: CatalogDrawingItem[] = [];
        const definitions: CatalogDrawingItem[] = [];
        const derived: CatalogDrawingItem[] = [];
        const other: CatalogDrawingItem[] = [];

        for (const entry of targetEntries) {
            const baseName = entry.localName ?? (entry.name.includes('.') ? entry.name.split('.').pop()! : entry.name);
            const canonicalName = substructureRuleName(structure.name, currentPath, baseName);
            const displayName = `${currentPath.join('.')}.${baseName}`;
            const localName = baseName;
            const item = classify(entry, canonicalName, displayName, localName, true, currentPath, targetName);

            // Displayed-over substructures import only first-order rules.
            if (subDeclDisplayedOver) {
                if (entry.drawing.isRule && checkIsFirstOrder(entry.drawing) === true) {
                    // Treat as axiom-like importable rule in "other" bucket? keep classification but only rules.
                    // Put into axioms/other based on original flags? Simpler: keep category but we only included rules.
                    if (item.isAxiom) axioms.push(item);
                    else if (item.isAdditionalAssumption) additionalAssumptionsList.push(item);
                    else if (isDefinition(entry.drawing, item.isFirstOrder)) {
                        // definitions are second-order by definition; should not happen given filter, but skip defensively
                    } else other.push(item);
                }
                continue;
            }

            if (item.isAxiom) axioms.push(item);
            else if (item.isAdditionalAssumption) additionalAssumptionsList.push(item);
            else if (isDefinition(entry.drawing, item.isFirstOrder)) definitions.push(item);
            else other.push(item);
        }

        const childSubNodes: SubstructureCatalogNode[] = [];
        if (targetDef && targetDef.substructures) {
            for (const [childSubKey, childSubDecl] of Object.entries(targetDef.substructures)) {
                childSubNodes.push(buildSubNode(childSubKey, childSubDecl.structure!, currentPath, childSubDecl.displayedOver));
            }
        }

        return {
            name: subKey,
            targetStructure: targetName,
            substructurePath: currentPath,
            axioms,
            additionalAssumptions: additionalAssumptionsList,
            definitions,
            derived,
            other,
            substructures: childSubNodes
        };
    };

    const subNodes: SubstructureCatalogNode[] = [];
    if (structure.substructures) {
        for (const [subKey, subDecl] of Object.entries(structure.substructures)) {
            subNodes.push(buildSubNode(subKey, subDecl.structure!, [], subDecl.displayedOver));
        }
    }

    const catalog: StructureCatalog = {
        structureName: structure.name,
        axioms: ownAxioms,
        additionalAssumptions: ownAssumptions,
        definitions: ownDefinitions,
        derived: [],
        other: ownOther,
        substructures: subNodes
    };
    redistributeDerivedRules(catalog);
    return catalog;
}

/** Walk a catalog node and all of its substructure nodes, depth first. */
function walkCatalogNodes(node: CatalogCategoryNode, visit: (node: CatalogCategoryNode) => void): void {
    visit(node);
    for (const sub of node.substructures) {
        walkCatalogNodes(sub, visit);
    }
}

/**
 * Compute the canonical names of rules that are deducible from the catalog's
 * axioms, additional assumptions and definitions.
 *
 * Deducibility is witnessed by the proof trace stored on a rule: a rule is
 * derived once every rule used in its trace is already available. This is
 * iterated so that rules derived from derived rules are found as well.
 */
function computeDerivedRuleNames(
    catalog: CatalogCategoryNode,
    structureName: string
): Set<string> {
    const available = new Set<string>();
    const candidates: CatalogDrawingItem[] = [];

    walkCatalogNodes(catalog, node => {
        for (const item of node.axioms) {
            if (item.isRule) available.add(item.name);
        }
        for (const item of node.additionalAssumptions) {
            if (item.isRule) available.add(item.name);
        }
        for (const item of node.definitions) {
            if (item.isRule) available.add(item.name);
        }
        for (const item of node.other) {
            if (item.isRule) candidates.push(item);
        }
    });

    const derived = new Set<string>();
    let changed = true;
    while (changed) {
        changed = false;
        for (const item of candidates) {
            if (available.has(item.name)) continue;
            const trace = item.drawing.proofTrace;
            if (!trace) continue;

            const path = item.substructurePath;
            const transportUsed = (used: string): string => {
                if (!path || path.length === 0) return used;
                const local = used.includes('.') ? used.slice(used.indexOf('.') + 1) : used;
                const subUsed = substructureRuleName(structureName, path, local);
                return available.has(subUsed) ? subUsed : used;
            };

            const traceSatisfied = trace.usedRuleNames.length > 0 &&
                trace.usedRuleNames.every(used => {
                    const transported = transportUsed(used);
                    if (available.has(transported)) return true;
                    if (available.has(used)) return true;
                    const local = used.includes('.') ? used.slice(used.indexOf('.') + 1) : used;
                    return available.has(local);
                });

            if (traceSatisfied) {
                available.add(item.name);
                derived.add(item.name);
                changed = true;
            }
        }
    }

    return derived;
}

/** Move derived rules out of "other" into the "derived" bucket of their node. */
function redistributeDerivedRules(catalog: StructureCatalog): void {
    const derived = computeDerivedRuleNames(catalog, catalog.structureName);
    if (derived.size === 0) return;
    walkCatalogNodes(catalog, node => {
        const remaining: CatalogDrawingItem[] = [];
        for (const item of node.other) {
            if (item.isRule && derived.has(item.name)) {
                node.derived.push(item);
            } else {
                remaining.push(item);
            }
        }
        node.other = remaining;
    });
}

/**
 * Compute the closure of available rules and sorts for an algebraic structure.
 * Only rules deducible from axioms, additional assumptions, and definitions are available.
 */
export function computeStructureAvailability(
    structure: StructureDefinition,
    getStructure: (name: string) => StructureDefinition | undefined,
    getAllDrawings: () => DrawingStoreEntry[],
    sortStore: SortStore,
    additionalAssumptions: Set<string> = new Set()
): StructureAvailability {
    const sortNames = new Set<string>(["Equality"]);
    const ruleNames = new Set<string>();
    const instances = new Map<string, RuleInstanceRef>();

    // 1. Gather all sorts belonging to this structure and its substructures
    for (const def of sortStore.getAllSorts()) {
        if (def.structure === structure.name) {
            sortNames.add(def.name);
        }
    }

    // 2. Build drawing catalog to identify base available rules
    const checkIsFO = (d: Drawing): boolean => {
        const rootLayers = d.getAllLayers().filter(l => l.parentId === null);
        if (rootLayers.length !== 1) return false;
        const children = d.getAllLayers().filter(l => l.parentId === rootLayers[0].id);
        return children.length === 1;
    };

    const catalog = buildStructureCatalog(
        structure,
        getStructure,
        getAllDrawings,
        additionalAssumptions,
        checkIsFO
    );

    // Build sort remap for each substructure path
    const buildRemapForPath = (targetStructureName: string, path: string[], remapFromParent: Record<string, string>): Record<string, string> => {
        const result: Record<string, string> = {};
        const targetSorts = sortStore.getAllSorts().filter(s => s.structure === targetStructureName);
        for (const s of targetSorts) {
            const local = s.localName ?? s.name;
            const mapped = remapFromParent[local] ?? remapFromParent[s.name];
            if (mapped) {
                const targetLocal = mapped;
                const resolved = `${structure.name}.${targetLocal}`;
                result[s.name] = resolved;
                result[local] = resolved;
                result[`${targetStructureName}.${local}`] = resolved;
            } else {
                const resolved = substructureRuleName(structure.name, path, local);
                result[s.name] = resolved;
                result[local] = resolved;
                result[`${targetStructureName}.${local}`] = resolved;
            }
        }
        return result;
    };

    const addRuleInstance = (item: CatalogDrawingItem): void => {
        if (instances.has(item.name)) return;
        let substructureInfo = undefined;
        if (item.isSubstructure && item.substructurePath && item.sourceStructure) {
            const subDecl = structure.substructures?.[item.substructurePath[0]];
            const remap = subDecl?.remap ?? {};
            const fullRemap = buildRemapForPath(item.sourceStructure, item.substructurePath, remap);
            const displayedOver = subDecl?.displayedOver;
            let baseRemap: Record<string, string> | undefined;
            let displayedSortNames: string[] | undefined;
            if (displayedOver) {
                const baseDecl = structure.substructures?.[displayedOver];
                const basePath = [displayedOver]; // v1: sibling base
                baseRemap = buildRemapForPath(baseDecl?.structure ?? item.sourceStructure, basePath, baseDecl?.remap ?? {});
                const targetSorts = sortStore.getAllSorts().filter(s => s.structure === item.sourceStructure);
                displayedSortNames = targetSorts.map(s => s.name);
            }
            substructureInfo = {
                structure: structure.name,
                name: item.substructurePath.join('.'),
                path: item.substructurePath,
                source: item.sourceDrawingName ?? item.name,
                remap: fullRemap,
                ...(displayedOver ? { displayedOver, baseRemap, displayedSortNames } : {})
            };
        }
        instances.set(item.name, {
            name: item.name,
            displayName: item.displayName,
            sourceName: item.sourceDrawingName ?? item.name,
            sourceStructure: item.sourceStructure,
            substructure: substructureInfo
        });
        ruleNames.add(item.name);
    };

    // Collect base rules: axioms, additional assumptions, definitions
    const collectRulesFromNode = (items: CatalogDrawingItem[]) => {
        for (const item of items) {
            if (item.isRule) {
                addRuleInstance(item);
            }
        }
    };

    const walkCatalogNode = (node: {
        axioms: CatalogDrawingItem[];
        additionalAssumptions: CatalogDrawingItem[];
        definitions: CatalogDrawingItem[];
        substructures: SubstructureCatalogNode[];
    }) => {
        collectRulesFromNode(node.axioms);
        collectRulesFromNode(node.additionalAssumptions);
        collectRulesFromNode(node.definitions);
        for (const sub of node.substructures) {
            walkCatalogNode(sub);
        }
    };
    walkCatalogNode(catalog);

    // Derived rules were already computed (with the same closure) while
    // building the catalog, so they can be added directly.
    const walkDerivedNode = (node: {
        derived: CatalogDrawingItem[];
        substructures: SubstructureCatalogNode[];
    }) => {
        collectRulesFromNode(node.derived);
        for (const sub of node.substructures) {
            walkDerivedNode(sub);
        }
    };
    walkDerivedNode(catalog);

    return { ruleNames, sortNames, instances };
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
    const saved = drawingToSavedDrawing(ref.name, source);

    // Displayed-over substructure: double each artefact into a base and lifted copy.
    if (ref.substructure.displayedOver) {
        const baseKey = ref.substructure.displayedOver;
        const baseRemap = ref.substructure.baseRemap ?? {};
        const displayedSorts = new Set(ref.substructure.displayedSortNames ?? []);
        const baseId = (id: string) => `${id}__base`;
        const liftedId = (id: string) => `${id}__lifted`;

        const remapDeps = (deps: Record<string, unknown> | undefined, toId: (id: string) => string): Record<string, unknown> => {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(deps ?? {})) {
                if (typeof v === 'string') out[k] = toId(v);
                else out[k] = v;
            }
            return out;
        };

        const doubled: typeof saved.artefacts = [];
        for (const artefact of saved.artefacts) {
            const inDisplayed = displayedSorts.has(artefact.sortName);
            const baseSort = baseRemap[artefact.sortName] ?? artefact.sortName;
            const liftedSort = remap[artefact.sortName] ?? artefact.sortName;

            // Base artefact
            doubled.push({
                ...artefact,
                id: baseId(artefact.id),
                sortName: baseSort,
                dependencies: remapDeps(artefact.dependencies as Record<string, unknown> | undefined, baseId) as Record<string, string>
            });

            // Lifted artefact
            const liftedDeps = remapDeps(artefact.dependencies as Record<string, unknown> | undefined, liftedId) as Record<string, string>;
            if (inDisplayed) {
                liftedDeps[baseKey] = baseId(artefact.id);
            }
            doubled.push({
                ...artefact,
                id: liftedId(artefact.id),
                sortName: liftedSort,
                dependencies: liftedDeps
            });
        }
        saved.artefacts = doubled;
        saved.rocqProof = undefined;
        saved.proofTrace = undefined;
        return hydrateDrawing(saved, sortStore);
    }

    saved.artefacts = saved.artefacts.map(artefact => ({
        ...artefact,
        sortName: remap[artefact.sortName] ?? artefact.sortName
    }));
    saved.rocqProof = undefined;
    saved.proofTrace = undefined;
    return hydrateDrawing(saved, sortStore);
}

/**
 * Return all substructure rule instances across all structures.
 */
export function getAllSubstructureRuleInstances(
    structures: StructureDefinition[],
    getStructure: (name: string) => StructureDefinition | undefined,
    getAllDrawings: () => DrawingStoreEntry[],
    sortStore: SortStore
): Map<string, RuleInstanceRef> {
    const allInstances = new Map<string, RuleInstanceRef>();
    for (const structure of structures) {
        const avail = computeStructureAvailability(structure, getStructure, getAllDrawings, sortStore);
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
