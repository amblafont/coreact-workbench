import defaultHrx from '../../test-fixtures/hrx/default.hrx?raw';
import type { DrawingStore, SortStore, StructureDefinition } from '../index.svelte.ts';
import { parseHrx } from '../hrx/codec';
import { parseStructureRecords, parseSortRecords, relativeSectionPaths } from '../hrx/parse';
import { materializeStructures } from '../core/structures';
import { parseRequires } from '../hrx/moduleRuntime';

let _parsed: { structures: StructureDefinition[]; moduleSources: Map<string, { source: string; requires: string[] }>; sortSources: Map<string, string> } | null = null;

function parsedDefault() {
    if (_parsed) return _parsed;
    const sections = parseHrx(defaultHrx).sections;
    const structures = parseStructureRecords(sections.get('structures.json') ?? '[]');
    // Fallback for plain-sorts archives (not used for default.hrx, but safe).
    if (structures.length === 0) {
        const records = parseSortRecords(sections.get('sorts.json') ?? '[]');
        structures.push({ name: 'category', sorts: records } as StructureDefinition);
    }
    const sortSources = new Map<string, string>();
    for (const path of relativeSectionPaths(sections, 'sorts/')) {
        sortSources.set(`category/${path.slice('sorts/'.length).replace(/\.js$/, '')}`, sections.get(path)!);
    }
    for (const structure of structures) {
        for (const path of relativeSectionPaths(sections, `${structure.name}/`)) {
            if (path.startsWith(`${structure.name}/modules/`) || path.startsWith(`${structure.name}/drawings.json`)) continue;
            if (!path.endsWith('.js')) continue;
            sortSources.set(path.replace(/\.js$/, ''), sections.get(path)!);
        }
    }
    const moduleSources = new Map<string, { source: string; requires: string[] }>();
    for (const path of relativeSectionPaths(sections, 'modules/')) {
        const source = sections.get(path)!;
        const name = path.slice('modules/'.length).replace(/\.js$/, '');
        moduleSources.set(name, { source, requires: parseRequires(source) });
    }
    for (const structure of structures) {
        for (const path of relativeSectionPaths(sections, `${structure.name}/modules/`)) {
            const source = sections.get(path)!;
            const name = path.slice(`${structure.name}/modules/`.length).replace(/\.js$/, '');
            moduleSources.set(`${structure.name}/${name}`, { source, requires: parseRequires(source) });
        }
    }
    _parsed = { structures, moduleSources, sortSources };
    return _parsed;
}

export function defaultHrxText(): string {
    return defaultHrx;
}

/** Structure names declared by the default HRX archive. */
export function defaultStructureNames(): string[] {
    return parsedDefault().structures.map(s => s.name);
}


export function defaultCategoryStructure(): StructureDefinition {
    const structure = parsedDefault().structures.find(s => s.name === 'category');
    if (!structure) throw new Error('Default HRX is missing the category structure.');
    return structuredClone(structure);
}

/**
 * Load the built-in default structures/sorts/modules into the given stores.
 * Does not load drawings from the archive.
 *
 * Reads the test-support copy at `test-fixtures/hrx/default.hrx` (not
 * `examples/`, which is reserved for production startup in `src/demo.ts`).
 * Registers only the `category` structure (the built-in base sorts used by most
 * tests/helpers). The full default workspace archive (including `doublecategory`
 * and drawings) is loaded by `src/demo.ts` via `loadHrxArchive`.
 */
export function registerDefaultSorts(sortStore: SortStore, drawingStore?: DrawingStore): void {
    if (sortStore.getSort('category.Vertex')) {
        if (drawingStore && !drawingStore.getStructure('category')) {
            drawingStore.setStructure(defaultCategoryStructure());
        }
        return;
    }

    const { structures, moduleSources, sortSources } = parsedDefault();
    const categoryOnly = structures.filter(s => s.name === 'category');

    // Ensure module sources are registered for runtime consumers (e.g. sort inspector/export paths).
    // Materialization compiles from the provided maps; also register on sortStore for completeness.
    for (const [name, mod] of moduleSources) {
        if (!sortStore.getModuleSource(name)) sortStore.registerModuleSource(name, mod);
    }

    materializeStructures(categoryOnly, sortStore, { sortSources, moduleSources });

    if (drawingStore) {
        for (const structure of categoryOnly) {
            if (!drawingStore.getStructure(structure.name)) {
                drawingStore.setStructure(structuredClone(structure));
            }
        }
    }
}
