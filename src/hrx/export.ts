import type { DrawingStore, SortStore } from '../index.svelte.ts';
import { serializeHrx } from './codec';
import { collectModuleClosure } from './moduleRuntime';
import { orderStructuresByDependency } from '../core/structures';
import { localizeSavedDrawingForStructure } from './parse';
import { DrawingStore as DS } from '../core/drawingStore';

/**
 * Export selected drawings and algebraic structures to an HRX archive.
 */
export function exportHrx(names: string[], sortStore: SortStore, drawingStore: DrawingStore): string {
    const allStructures = drawingStore.getStructures();
    const structureMap = new Map(allStructures.map(s => [s.name, s]));

    // Determine needed structures:
    // Any structure owning one of the selected drawings, or all structures if drawings belong to them.
    const neededStructureNames = new Set<string>();
    for (const name of names) {
        const entry = drawingStore.getDrawing(name);
        if (entry?.structureName) {
            neededStructureNames.add(entry.structureName);
        }
    }
    // If no specific structure was selected by drawings, include non-default user-defined structures
    if (neededStructureNames.size === 0) {
        const nonDefaultStructures = allStructures.filter(s => s.name !== 'category');
        for (const s of nonDefaultStructures) {
            neededStructureNames.add(s.name);
        }
    }

    // Transitively include substructures and copyOf references
    const toVisit = [...neededStructureNames];
    while (toVisit.length > 0) {
        const sName = toVisit.pop()!;
        const s = structureMap.get(sName);
        if (!s) continue;
        if (s.substructures) {
            for (const sub of Object.values(s.substructures)) {
                if (!neededStructureNames.has(sub.structure) && structureMap.has(sub.structure)) {
                    neededStructureNames.add(sub.structure);
                    toVisit.push(sub.structure);
                }
            }
        }
        if (s.sorts) {
            for (const sortDecl of s.sorts) {
                if (sortDecl.copyOf && sortDecl.copyOf.includes('.')) {
                    const target = sortDecl.copyOf.split('.')[0];
                    if (!neededStructureNames.has(target) && structureMap.has(target)) {
                        neededStructureNames.add(target);
                        toVisit.push(target);
                    }
                }
            }
        }
    }

    const exportedStructures = orderStructuresByDependency(
        allStructures.filter(s => neededStructureNames.has(s.name))
    );

    const sections = new Map<string, string>();

    // 1. structures.json
    if (exportedStructures.length > 0) {
        sections.set('structures.json', `${JSON.stringify(exportedStructures, null, 2)}\n`);
    }

    // 2. Sort draw implementations: <structure>/<sort>.js
    const moduleRoots = new Set<string>();
    for (const s of exportedStructures) {
        for (const sortDecl of (s.sorts ?? [])) {
            const canonicalName = `${s.name}.${sortDecl.name}`;
            const src = sortStore.getSortSource(canonicalName);
            if (src && src.drawBody) {
                sections.set(`${s.name}/${sortDecl.name}.js`, `${src.drawBody.replace(/\s+$/, '')}\n`);
                for (const req of src.requires) {
                    moduleRoots.add(req);
                }
            }
        }
    }

    // 3. Modules: <structure>/modules/<module>.js and js/<module>.js
    const allModules = sortStore.getAllModuleSources();
    for (const [modKey, modSource] of allModules) {
        if (modKey.includes('/')) {
            // Structure-scoped module e.g. category/geometry
            const [sName, mName] = modKey.split('/');
            sections.set(`${sName}/modules/${mName}.js`, `${modSource.source.replace(/\s+$/, '')}\n`);
        }
    }

    // 4. Drawings per structure: <structure>/drawings.json
    const selectedDrawings = names.map(n => drawingStore.getDrawing(n)).filter((d): d is NonNullable<typeof d> => !!d);

    const drawingsByStructure = new Map<string, typeof selectedDrawings>();
    const topLevelDrawings: typeof selectedDrawings = [];

    for (const entry of selectedDrawings) {
        if (entry.structureName && neededStructureNames.has(entry.structureName)) {
            let list = drawingsByStructure.get(entry.structureName);
            if (!list) {
                list = [];
                drawingsByStructure.set(entry.structureName, list);
            }
            list.push(entry);
        } else {
            topLevelDrawings.push(entry);
        }
    }

    for (const [sName, list] of drawingsByStructure) {
        const localizedDrawings = list.map(entry => {
            const saved = DS.drawingToSavedDrawing(entry.name, entry.drawing);
            if (entry.parentName) saved.parentName = entry.parentName;
            if (entry.proved) saved.proved = true;
            return localizeSavedDrawingForStructure(saved, sName);
        });
        sections.set(`${sName}/drawings.json`, `${JSON.stringify({ drawings: localizedDrawings }, null, 2)}\n`);
    }

    if (exportedStructures.length === 0) {
        const neededSorts = new Set<string>();
        for (const entry of selectedDrawings) {
            for (const art of entry.drawing.getArtefacts()) {
                if (art.sortName !== 'Equality') neededSorts.add(art.sortName);
            }
        }
        if (neededSorts.size === 0) {
            for (const s of sortStore.getSortNames()) neededSorts.add(s);
        }
        const sortRecords: Array<Record<string, unknown>> = [];
        for (const sName of sortStore.getSortNames()) {
            if (!neededSorts.has(sName)) continue;
            const def = sortStore.getSort(sName);
            if (def && !def.name.includes('.')) {
                sortRecords.push({
                    name: def.name,
                    data: def.attributes,
                    deps: def.dependencies,
                    equations: def.equations.map(eq => eq.raw)
                });
                const src = sortStore.getSortSource(sName);
                if (src) {
                    sections.set(`sorts/${sName}.js`, `${src.drawBody.replace(/\s+$/, '')}\n`);
                    for (const req of src.requires) {
                        moduleRoots.add(req);
                    }
                }
            }
        }
        if (sortRecords.length > 0) {
            sections.set('sorts.json', `${JSON.stringify(sortRecords, null, 2)}\n`);
        }
    }

    if (topLevelDrawings.length > 0) {
        const savedList = topLevelDrawings.map(entry => {
            const saved = DS.drawingToSavedDrawing(entry.name, entry.drawing);
            if (entry.parentName) saved.parentName = entry.parentName;
            if (entry.proved) saved.proved = true;
            return saved;
        });
        sections.set('drawings.json', `${JSON.stringify({ drawings: savedList }, null, 2)}\n`);
    }

    // Collect global modules
    const globalModules = new Map<string, { source: string; requires: string[] }>();
    for (const [k, v] of allModules) {
        if (!k.includes('/')) globalModules.set(k, v);
    }
    const globalRoots = Array.from(moduleRoots).filter(r => !r.includes('/') && globalModules.has(r));
    const neededGlobal = collectModuleClosure(globalModules, globalRoots);
    for (const mName of neededGlobal) {
        const m = globalModules.get(mName);
        if (m) {
            sections.set(`js/${mName}.js`, `${m.source.replace(/\s+$/, '')}\n`);
        }
    }

    return serializeHrx(sections);
}
