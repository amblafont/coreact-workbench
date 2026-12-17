import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Drawing, DrawingStore, SortStore } from '../index.svelte.ts';
import { registerDefaultSorts } from '../test-support/defaultHrx';
import { makeVertex, newSortStore } from '../test-support/helpers.ts';
import { parseHrx, serializeHrx } from './codec';
import { buildModuleApi, parseRequires } from './moduleRuntime';
import { analyseHrxArchive, applyHrxImportPlan, loadHrxArchive, validateHrxPlan } from './load';
import { exportHrx } from './export';
import { PROOF_TRACE_VERSION } from '../proof_trace';

const EXAMPLE = readFileSync(new URL('../../test-fixtures/hrx/newformat.hrx', import.meta.url), 'utf8');
const DEFAULT_HRX = readFileSync(new URL('../../test-fixtures/hrx/default.hrx', import.meta.url), 'utf8');
const FIBRATION_DISPLAYED_DEP = readFileSync(
    new URL('../../test-fixtures/hrx/fibration-displayed-dep.hrx', import.meta.url),
    'utf8'
);

function chainableContext(): any {
    const element: any = {};
    for (const method of ['attr', 'append', 'insert', 'style', 'text', 'classed', 'on']) {
        element[method] = () => element;
    }
    return { append: () => element, insert: () => element };
}

describe('HRX codec', () => {
    it('round-trips section bodies', () => {
        const sections = new Map<string, string>([
            ['structures.json', '[]\n'],
            ['js/a.js', 'return 1;\n']
        ]);
        const parsed = parseHrx(serializeHrx(sections));
        expect(Array.from(parsed.sections.keys())).toEqual(['structures.json', 'js/a.js']);
        expect(parsed.sections.get('js/a.js')).toBe('return 1;');
    });

    it('lengthens the boundary when a body line would collide', () => {
        const hrx = serializeHrx(new Map([
            ['a.txt', '<===> not a header\nline'],
            ['b.txt', 'plain']
        ]));
        expect(hrx).toContain('<====> a.txt');
        expect(parseHrx(hrx).sections.get('a.txt')).toBe('<===> not a header\nline');
    });
});

describe('HRX archive support', () => {
    it('loads the example archive and exposes its modules', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const result = loadHrxArchive(EXAMPLE, sortStore, drawingStore);

        expect(result.sortsAdded).toEqual(['category.Vertex', 'category.Edge']);
        expect(result.drawings.map(d => d.name)).toEqual(['category.Example']);
        expect(sortStore.getSort('category.Edge')?.attributes.bend).toEqual({
            type: 'slider', min: -500, max: 500, default: 0
        });

        const drawing = drawingStore.getDrawing('category.Example')!.drawing;
        const artefacts = drawing.getArtefacts();
        expect(artefacts.map(a => a.sortName)).toEqual(['category.Vertex', 'category.Vertex', 'category.Edge']);
        const edge = artefacts.find(a => a.sortName === 'category.Edge')!;
        expect(edge.dependencies.source.sortName).toBe('category.Vertex');
        expect(edge.dependencies.target.sortName).toBe('category.Vertex');
        expect(edge.getResolvedData().source.position).toEqual([412, 353]);

        const archive = parseHrx(EXAMPLE);
        const modules = new Map(
            Array.from(archive.sections.entries())
                .filter(([path]) => path.startsWith('js/'))
                .map(([path, source]) => [path.slice(3, -3), { source, requires: parseRequires(source) }])
        );
        const api = buildModuleApi(modules, Array.from(modules.keys()));
        expect(typeof api.hookStartOffset).toBe('function');
        expect((api.hookStartOffset as (w: number) => number)(2)).toBeGreaterThan(20);
        const midpoint = (api.arrow as { edgeMidpoint: (...args: any[]) => [number, number] })
            .edgeMidpoint([0, 0], [100, 0], 0, 2, false);
        expect(midpoint[0]).toBeCloseTo(47.5);
        expect(midpoint[1]).toBe(0);
    });

    it('materializes chain sorts with content sort attributes when loading default HRX', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(DEFAULT_HRX, sortStore, drawingStore);

        const edgeAttrs = sortStore.getSort('category.Edge')?.attributes;
        expect(edgeAttrs?.bend).toEqual({
            type: 'slider', min: -500, max: 500, default: 0
        });
        expect(edgeAttrs?.width).toBe('number');

        const pathAttrs = sortStore.getSort('chain_category.Path')?.attributes;
        expect(pathAttrs).toBeDefined();
        expect(pathAttrs).toEqual(edgeAttrs);
        expect(pathAttrs?.width).toBe('number');
        expect(pathAttrs?.bend).toEqual({
            type: 'slider', min: -500, max: 500, default: 0
        });
    });

    it('binds module APIs into imported draw functions', () => {
        const sortStore = new SortStore();
        loadHrxArchive(EXAMPLE, sortStore, new DrawingStore());

        const edge = sortStore.getSort('category.Edge')!;
        const result = edge.drawFunction(
            {
                source: { position: [0, 0] },
                target: { position: [100, 0] },
                width: 2,
                bend: 0
            },
            chainableContext()
        );

        expect(result).toBeDefined();
    });

    it('exports only the sorts and modules needed by the selected drawings', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        // Add an extra sort that is not used by the exported drawing.
        sortStore.newSort('category.Pullback', { p1: 'category.Edge', p2: 'category.Edge', q1: 'category.Edge', q2: 'category.Edge' }, {}, () => null);
        sortStore.setSortSource('category.Pullback', { drawBody: 'return 1;', requires: [] });
        // Override Edge source to require a global module so we can assert module selection.
        sortStore.registerModuleSource('geometry', { source: 'return 1;', requires: [] });
        sortStore.setSortSource('category.Edge', { drawBody: '//!Require geometry\nreturn 1;', requires: ['geometry'] });

        const hrx = exportHrx(['category.Example'], sortStore, drawingStore);
        const sections = parseHrx(hrx).sections;
        const structures = JSON.parse(sections.get('structures.json')!) as Array<{ name: string; sorts?: Array<{ name: string }> }>;
        const sortNames = (structures.find(s => s.name === 'category')?.sorts ?? []).map(s => s.name);

        expect(sortNames).toEqual(['Vertex', 'Edge']);
        expect(sections.has('category/Vertex.js')).toBe(true);
        expect(sections.has('category/Edge.js')).toBe(true);
        expect(sections.has('category/Pullback.js')).toBe(false);
        expect(sections.has('js/geometry.js')).toBe(true);
        expect(sections.has('js/arrow.js')).toBe(false);
        expect(sections.has('category/drawings.json')).toBe(true);

        const freshSorts = new SortStore();
        const freshDrawings = new DrawingStore();
        const roundTrip = loadHrxArchive(hrx, freshSorts, freshDrawings);
        expect(roundTrip.sortsAdded).toEqual(['category.Vertex', 'category.Edge']);
        expect(freshDrawings.getDrawing('category.Example')).toBeDefined();
    });

    it('round-trips a reversible second-order rule through an HRX archive', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        registerDefaultSorts(sortStore, drawingStore);

        const rule = new Drawing(sortStore);
        const v0 = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = rule.newArtefact('category.Vertex', {}, { position: [1, 0], label: 'v1' }, 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'concl-edge' }, 'conclusion');
        rule.addLayer('premise', 'Premise', 'root');
        const dv = rule.newArtefact('category.Vertex', {}, { position: [2, 0], label: 'dv' }, 'premise');
        rule.addLayer('premise-concl', 'Premise concl', 'premise');
        rule.newArtefact('category.Edge', { source: dv, target: v1 }, { width: 2, bend: 0, label: 'premise-edge' }, 'premise-concl');
        rule.setIsRule(true);
        rule.setIsReversible(true);
        drawingStore.addDrawing('Rev', rule, 'category');

        const hrx = exportHrx(['Rev'], sortStore, drawingStore);

        const freshSorts = new SortStore();
        const freshDrawings = new DrawingStore();
        registerDefaultSorts(freshSorts, freshDrawings);
        loadHrxArchive(hrx, freshSorts, freshDrawings);

        const reloaded = freshDrawings.getDrawing('Rev')!.drawing;
        expect(reloaded.isRule).toBe(true);
        expect(freshDrawings.checkIsFirstOrder(reloaded)).toBe(false);
        expect(reloaded.isReversible).toBe(true);
    });

    it('ignores a top-level drawings.json section', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const payload = JSON.parse(sections.get('category/drawings.json')!);
        sections.set('category/drawings.json', JSON.stringify(payload));
        sections.delete('category/drawings.json');

        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        const result = loadHrxArchive(serializeHrx(sections), sortStore, drawingStore);

        expect(result.drawings).toEqual([]);
        expect(drawingStore.getAllNames()).toEqual([]);
    });

    it('exports drawings under their structure and never at the archive root', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        const drawing = new Drawing(sortStore);
        makeVertex(drawing, 'a');
        drawingStore.addDrawing('Loose', drawing, 'category');

        const sections = parseHrx(exportHrx(['Loose'], sortStore, drawingStore)).sections;
        expect(sections.has('category/drawings.json')).toBe(true);
        expect(sections.has('drawings.json')).toBe(false);
    });

    it('treats a sort without a data field as having empty data', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const structures = JSON.parse(sections.get('structures.json')!) as Array<any>;
        delete structures[0].sorts.find((record: any) => record.name === 'Vertex').data;
        sections.set('structures.json', JSON.stringify(structures));
        sections.set('category/drawings.json', '{"drawings":[]}\n');

        const archive = serializeHrx(sections);
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });

        expect(plan.errors).toEqual([]);
        expect(plan.sorts.map(row => [row.name, row.kind, row.decision])).toEqual([
            ['category.Vertex', 'new', 'add'],
            ['category.Edge', 'new', 'add']
        ]);
        expect(plan.sorts.every(row => !row.error)).toBe(true);

        loadHrxArchive(archive, sortStore, drawingStore);
        expect(sortStore.getSort('category.Vertex')!.attributes).toEqual({});
        expect(sortStore.getSort('category.Edge')!.attributes.bend).toEqual({
            type: 'slider', min: -500, max: 500, default: 0
        });
    });

    it('matches an existing attribute-free sort when the archive omits data', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const structures = JSON.parse(sections.get('structures.json')!) as Array<any>;
        delete structures[0].sorts.find((record: any) => record.name === 'Vertex').data;
        sections.set('structures.json', JSON.stringify(structures));
        sections.set('category/drawings.json', '{"drawings":[]}\n');

        const sortStore = new SortStore();
        sortStore.newSort('category.Vertex', {}, {}, () => null);
        const plan = analyseHrxArchive(serializeHrx(sections), sortStore, new DrawingStore(), { ui: true });

        const vertex = plan.sorts.find(row => row.name === 'category.Vertex')!;
        expect(vertex.kind).toBe('existing');
        expect(vertex.error).toBeUndefined();
    });

    it('still rejects a sort whose data field is present but not an object', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const structures = JSON.parse(sections.get('structures.json')!) as Array<any>;
        structures[0].sorts[0].data = null;
        sections.set('structures.json', JSON.stringify(structures));

        expect(() => analyseHrxArchive(serializeHrx(sections), new SortStore(), new DrawingStore()))
            .toThrow(/data must be an object/);
    });

    it('imports a sort without a drawing JS section as a no-op draw function', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.delete('category/Vertex.js');
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.errors).toEqual([]);
        expect(plan.sorts.every(row => !row.error)).toBe(true);
        expect(plan.sorts.find(row => row.name === 'category.Vertex')!.decision).toBe('add');

        expect(loadHrxArchive(archive, sortStore, drawingStore).sortsAdded).toEqual(['category.Vertex', 'category.Edge']);
        expect(sortStore.getSortSource('category.Vertex')).toBeUndefined();
        expect(sortStore.getSort('category.Vertex')!.drawFunction({} as any, {} as any)).toBeNull();

        const exported = parseHrx(exportHrx(['category.Example'], sortStore, drawingStore)).sections;
        const structures = JSON.parse(exported.get('structures.json')!) as Array<any>;
        expect(structures[0].sorts.map((sort: { name: string }) => sort.name)).toEqual(['Vertex', 'Edge']);
        expect(exported.has('category/Vertex.js')).toBe(false);
        expect(exported.has('category/Edge.js')).toBe(true);
    });

    it('keeps an existing sort drawing when the archive omits its JS section', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.delete('category/Vertex.js');
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        sortStore.newSort('category.Vertex', {}, { position: 'position' }, () => null);
        sortStore.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, () => null);
        sortStore.setSortSource('category.Vertex', { drawBody: 'return 42;', requires: [] });
        const drawingStore = new DrawingStore();
        const originalSource = sortStore.getSortSource('category.Vertex');
        const originalDraw = sortStore.getSort('category.Vertex')!.drawFunction;

        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        const vertex = plan.sorts.find(row => row.name === 'category.Vertex')!;
        expect(vertex.kind).toBe('existing');
        expect(vertex.error).toBeUndefined();
        expect(vertex.drawFunctionsEqual).toBe(true);
        expect(vertex.replaceDrawFunctions).toBe(false);

        loadHrxArchive(archive, sortStore, drawingStore);
        expect(sortStore.getSortSource('category.Vertex')).toEqual(originalSource);
        expect(sortStore.getSort('category.Vertex')!.drawFunction).toBe(originalDraw);
    });

    it('allows an archive with no drawing sections', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.delete('category/drawings.json');
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.sorts.map(row => row.name)).toEqual(['category.Vertex', 'category.Edge']);
        expect(plan.drawings).toEqual([]);
        expect(validateHrxPlan(plan, sortStore, drawingStore).hasErrors).toBe(false);

        const result = loadHrxArchive(archive, sortStore, drawingStore);
        expect(result.sortsAdded).toEqual(['category.Vertex', 'category.Edge']);
        expect(result.drawings).toEqual([]);
        expect(drawingStore.getAllNames()).toEqual([]);
    });

    it('allows an archive with no structure sort declarations when the sorts already exist', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.set('structures.json', JSON.stringify([{ name: 'category', sorts: [] }]));
        sections.delete('category/Vertex.js');
        sections.delete('category/Edge.js');
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        sortStore.newSort('category.Vertex', {}, { position: 'position' }, () => null);
        sortStore.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, () => null);
        const drawingStore = new DrawingStore();
        drawingStore.setStructure({ name: 'category' });
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.sorts).toEqual([]);
        expect(plan.drawings.map(row => row.name)).toEqual(['category.Example']);
        expect(validateHrxPlan(plan, sortStore, drawingStore).hasErrors).toBe(false);

        const result = loadHrxArchive(archive, sortStore, drawingStore);
        expect(result.sortsAdded).toEqual([]);
        expect(result.drawings.map(drawing => drawing.name)).toEqual(['category.Example']);
        expect(drawingStore.getDrawing('category.Example')).toBeDefined();
    });

    it('reports unavailable sorts instead of rejecting an archive with no declared sorts', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.set('structures.json', JSON.stringify([{ name: 'category', sorts: [] }]));
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.sorts).toEqual([]);
        expect(plan.drawings.map(row => row.name)).toEqual(['category.Example']);

        const validation = validateHrxPlan(plan, sortStore, drawingStore);
        expect(validation.hasErrors).toBe(true);
        expect(validation.drawingErrors[0]).toMatch(/Sort 'category.Vertex' is not available/);
        expect(() => loadHrxArchive(archive, sortStore, drawingStore))
            .toThrow(/Sort 'category.Vertex' is not available/);
    });

    it('allows an archive with no sort declarations and no drawing sections', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.set('structures.json', JSON.stringify([{ name: 'Mono', sorts: [] }]));
        sections.delete('category/drawings.json');
        sections.delete('category/Vertex.js');
        sections.delete('category/Edge.js');
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.sorts).toEqual([]);
        expect(plan.drawings).toEqual([]);
        expect(plan.structures).toEqual([{ name: 'Mono', substructures: undefined, sorts: undefined, structure: { name: 'Mono' }, action: 'add' }]);
        expect(validateHrxPlan(plan, sortStore, drawingStore).hasErrors).toBe(false);

        const result = loadHrxArchive(archive, sortStore, drawingStore);
        expect(result.sortsAdded).toEqual([]);
        expect(result.drawings).toEqual([]);
        expect(result.structuresAdded).toEqual(['Mono']);
    });
});

describe('built-in sorts', () => {
    it('binds the geometry module into draw functions that use it', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);

        const edge = sortStore.getSort('category.Edge')!;
        const result = edge.drawFunction(
            {
                source: { position: [0, 0] },
                target: { position: [100, 0] },
                width: 2,
                bend: 0
            },
            chainableContext()
        );

        expect(result).toBeDefined();
    });
});

describe('HRX merge policy', () => {
    it('rejects a same-name sort with different data fields', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        sortStore.newSort('category.Vertex', {}, { position: 'position', label: 'string' }, () => null);

        expect(() => loadHrxArchive(EXAMPLE, sortStore, drawingStore)).toThrow(/incompatible equations|different dependencies|Consistency Check Failed/);
    });

    it('keeps an existing matching sort definition', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        sortStore.newSort('category.Vertex', {}, { position: 'position' }, () => null);
        sortStore.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, () => null);
        const originalVertex = sortStore.getSort('category.Vertex')!.drawFunction;

        const result = loadHrxArchive(EXAMPLE, sortStore, drawingStore);

        expect(result.sortsKept).toEqual(['category.Vertex', 'category.Edge']);
        expect(sortStore.getSort('category.Vertex')!.drawFunction).toBe(originalVertex);
    });

    it('renames structurally different drawings and skips exact duplicates', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);

        const second = loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        expect(second.drawings[0].action).toBe('kept');

        const modified = parseHrx(EXAMPLE);
        const drawings = JSON.parse(modified.sections.get('category/drawings.json')!);
        drawings.drawings[0].artefacts.push({
            id: 'a4', sortName: 'Vertex', layerId: 'root', dependencies: {},
            data: { position: [1, 2], label: 'extra' }
        });
        modified.sections.set('category/drawings.json', JSON.stringify(drawings));

        const third = loadHrxArchive(serializeHrx(modified.sections), sortStore, drawingStore);
        expect(third.drawings[0].action).toBe('renamed');
        expect(third.drawings[0].name).toBe('category.Example (1)');
    });

    it('lets the caller choose for drawings differing only in data', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);

        const modified = parseHrx(EXAMPLE);
        const drawings = JSON.parse(modified.sections.get('category/drawings.json')!);
        drawings.drawings[0].artefacts[0].data.position = [999, 999];
        modified.sections.set('category/drawings.json', JSON.stringify(drawings));

        const kept = loadHrxArchive(serializeHrx(modified.sections), sortStore, drawingStore, {
            resolveDrawingConflict: () => 'keepExisting'
        });
        expect(kept.drawings[0].action).toBe('kept');
        expect(drawingStore.getDrawing('Example')!.drawing.getArtefacts()[0].data.position).toEqual([218, 345]);

        const replaced = loadHrxArchive(serializeHrx(modified.sections), sortStore, drawingStore, {
            resolveDrawingConflict: () => 'keepImported'
        });
        expect(replaced.drawings[0].action).toBe('replaced');
        expect(drawingStore.getDrawing('Example')!.drawing.getArtefacts()[0].data.position).toEqual([999, 999]);
    });
});

describe('HRX import preview', () => {
    it('defaults new sorts and drawings to Add, and existing rows to unchanged or Skip', () => {
        const freshSorts = new SortStore();
        const freshDrawings = new DrawingStore();
        const freshPlan = analyseHrxArchive(EXAMPLE, freshSorts, freshDrawings, { ui: true });
        expect(freshPlan.sorts.map(row => [row.name, row.kind, row.decision])).toEqual([
            ['category.Vertex', 'new', 'add'],
            ['category.Edge', 'new', 'add']
        ]);
        expect(freshPlan.drawings[0]).toMatchObject({ name: 'category.Example', kind: 'new', decision: 'add' });
        expect(validateHrxPlan(freshPlan, freshSorts, freshDrawings).hasErrors).toBe(false);

        const sortStore = new SortStore();
        sortStore.newSort('category.Vertex', {}, { position: 'position' }, () => null);
        sortStore.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, () => null);
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);

        const plan = analyseHrxArchive(EXAMPLE, sortStore, drawingStore, { ui: true });
        expect(plan.sorts.map(row => [row.name, row.kind])).toEqual([
            ['category.Vertex', 'existing'],
            ['category.Edge', 'existing']
        ]);
        expect(plan.sorts.every(row =>
            row.keepEquations && !row.replaceDrawFunctions && row.equationsEqual && !row.weakerEquations
        )).toBe(true);
        // The built-in sources differ textually from the ones in the example archive.
        expect(plan.sorts.every(row => !row.drawFunctionsEqual)).toBe(true);
        expect(plan.drawings[0]).toMatchObject({ requestedName: 'category.Example', kind: 'existing', decision: 'skip' });
    });

    it('commits only accepted rows and leaves the stores untouched on Skips', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(EXAMPLE, sortStore, drawingStore, { ui: true });

        for (const row of plan.sorts) row.decision = 'skip';
        plan.drawings[0].decision = 'skip';
        expect(validateHrxPlan(plan, sortStore, drawingStore).hasErrors).toBe(false);

        applyHrxImportPlan(EXAMPLE, plan, sortStore, drawingStore);
        expect(sortStore.getSortNames()).toEqual([]);
        expect(drawingStore.getAllNames()).toEqual([]);
    });

    it('reports and blocks a skipped sort needed by a kept drawing', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(EXAMPLE, sortStore, drawingStore, { ui: true });
        for (const row of plan.sorts) row.decision = 'skip';

        const validation = validateHrxPlan(plan, sortStore, drawingStore);
        expect(validation.hasErrors).toBe(true);
        expect(validation.drawingErrors[0]).toMatch(/Sort 'category.Vertex' is not available/);
        expect(() => applyHrxImportPlan(EXAMPLE, plan, sortStore, drawingStore))
            .toThrow(/Sort 'category.Vertex' is not available/);
        expect(sortStore.getSortNames()).toEqual([]);
    });

    it('allows an archive with a missing sort source', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.delete('category/Edge.js');
        const archive = serializeHrx(sections);
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();

        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.sorts.find(row => row.name === 'category.Edge')!.error).toBeUndefined();
        expect(validateHrxPlan(plan, sortStore, drawingStore).hasErrors).toBe(false);

        applyHrxImportPlan(archive, plan, sortStore, drawingStore);
        expect(sortStore.getSortNames()).toEqual(['category.Vertex', 'category.Edge']);
        expect(sortStore.getSortSource('category.Edge')).toBeUndefined();
    });

    it('renames or replaces an existing drawing on request', () => {
        function modifiedExample(): string {
            const sections = parseHrx(EXAMPLE).sections;
            const drawings = JSON.parse(sections.get('category/drawings.json')!);
            drawings.drawings[0].artefacts[0].data.position = [999, 999];
            sections.set('category/drawings.json', JSON.stringify(drawings));
            return serializeHrx(sections);
        }

        const renamedSorts = new SortStore();
        registerDefaultSorts(renamedSorts);
        const renamedDrawings = new DrawingStore();
        loadHrxArchive(EXAMPLE, renamedSorts, renamedDrawings);
        const archive = modifiedExample();
        const renamePlan = analyseHrxArchive(archive, renamedSorts, renamedDrawings, { ui: true });
        expect(renamePlan.drawings[0].decision).toBe('skip');
        renamePlan.drawings[0].decision = 'rename';
        renamePlan.drawings[0].renameTo = 'Imported copy';
        applyHrxImportPlan(archive, renamePlan, renamedSorts, renamedDrawings);
        expect(renamedDrawings.getDrawing('Imported copy')).toBeDefined();
        expect(renamedDrawings.getDrawing('Example')!.drawing.getArtefacts()[0].data.position)
            .toEqual([218, 345]);

        const replaceSorts = new SortStore();
        registerDefaultSorts(replaceSorts);
        const replaceDrawings = new DrawingStore();
        loadHrxArchive(EXAMPLE, replaceSorts, replaceDrawings);
        const replacePlan = analyseHrxArchive(archive, replaceSorts, replaceDrawings, { ui: true });
        replacePlan.drawings[0].decision = 'replace';
        applyHrxImportPlan(archive, replacePlan, replaceSorts, replaceDrawings);
        expect(replaceDrawings.getDrawing('Example')!.drawing.getArtefacts()[0].data.position)
            .toEqual([999, 999]);
    });

    it('suggests unique names for duplicate drawing names inside one archive', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const drawings = JSON.parse(sections.get('category/drawings.json')!);
        drawings.drawings.push(structuredClone(drawings.drawings[0]));
        sections.set('category/drawings.json', JSON.stringify(drawings));
        const archive = serializeHrx(sections);

        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        const plan = analyseHrxArchive(archive, sortStore, drawingStore, { ui: true });
        expect(plan.drawings.map(row => row.name)).toEqual(['category.Example', 'category.Example (1)']);

        applyHrxImportPlan(archive, plan, sortStore, drawingStore);
        expect(drawingStore.getDrawing('category.Example')).toBeDefined();
        expect(drawingStore.getDrawing('category.Example (1)')).toBeDefined();
    });

    it('applies existing sort draw-function replacement from structure archives', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.set('category/Vertex.js', `${sections.get('category/Vertex.js')}\n// preview marker\n`);
        const archive = serializeHrx(sections);

        const workspace = new SortStore();
        const drawings = new DrawingStore();
        loadHrxArchive(EXAMPLE, workspace, drawings);
        const originalBody = workspace.getSortSource('category.Vertex')!.drawBody;
        const plan = analyseHrxArchive(archive, workspace, drawings, { ui: true });

        const vertex = plan.sorts.find(row => row.name === 'category.Vertex')!;
        expect(vertex.equationsEqual).toBe(true);
        expect(vertex.drawFunctionsEqual).toBe(false);
        vertex.replaceDrawFunctions = true;

        applyHrxImportPlan(archive, plan, workspace, drawings);
        expect(workspace.getSortSource('category.Vertex')!.drawBody).toContain('preview marker');
        expect(workspace.getSortSource('category.Vertex')!.drawBody).not.toBe(originalBody);
    });

    it('reports incompatible equations without marking them as weaker', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const structures = JSON.parse(sections.get('structures.json')!) as Array<any>;
        structures[0].sorts.push({
            name: 'Triangle',
            data: { bend: { type: 'slider', min: -500, max: 500, default: 0 } },
            deps: { '1': 'Edge', '2': 'Edge', o: 'Edge' },
            equations: ['1.source = o.source', '1.target = 2.source', '2.target = o.target']
        });
        sections.set('structures.json', JSON.stringify(structures));
        sections.set('category/Triangle.js', 'return 1;');
        const workspace = new SortStore();
        const drawings = new DrawingStore();
        loadHrxArchive(serializeHrx(sections), workspace, drawings);

        const bad = parseHrx(serializeHrx(sections)).sections;
        const badStructures = JSON.parse(bad.get('structures.json')!) as Array<any>;
        badStructures[0].sorts.find((s: any) => s.name === 'Triangle').equations = ['1.source = 1.target'];
        bad.set('structures.json', JSON.stringify(badStructures));
        const archive = serializeHrx(bad);

        const plan = analyseHrxArchive(archive, workspace, drawings, { ui: true });
        const triangle = plan.sorts.find(row => row.name === 'category.Triangle')!;
        expect(triangle.equationsEqual).toBe(false);
        expect(triangle.weakerEquations).toBe(false);
        expect(triangle.error).toMatch(/incompatible equations|different dependencies, data fields, or equations/);
    });

    it('never imports an identical drawing even if the plan requests a change', () => {
        const sortStore = new SortStore();
        registerDefaultSorts(sortStore);
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        const before = drawingStore.exportDrawingJSON('category.Example');

        const plan = analyseHrxArchive(EXAMPLE, sortStore, drawingStore, { ui: true });
        expect(plan.drawings[0]).toMatchObject({ collision: 'duplicate', decision: 'skip' });
        plan.drawings[0].decision = 'replace';
        applyHrxImportPlan(EXAMPLE, plan, sortStore, drawingStore);

        expect(drawingStore.getAllNames()).toEqual(['category.Example']);
        expect(drawingStore.exportDrawingJSON('category.Example')).toBe(before);
    });

    it('routes proof-only archive differences through the drawing conflict resolver', () => {
        const sections = parseHrx(EXAMPLE).sections;
        const payload = JSON.parse(sections.get('category/drawings.json')!);
        const importedProof = 'Lemma Example_rule : True.\nProof. exact I. Qed.\n';
        payload.drawings[0].rocqProof = importedProof;
        payload.drawings[0].proofTrace = {
            version: PROOF_TRACE_VERSION,
            drawingName: 'category.Example',
            usedRuleNames: [],
            steps: []
        };
        sections.set('category/drawings.json', JSON.stringify(payload));
        const archive = serializeHrx(sections);

        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        const before = drawingStore.exportDrawingJSON('category.Example');

        const kept = loadHrxArchive(archive, sortStore, drawingStore);
        expect(kept.drawings[0].action).toBe('kept');
        expect(drawingStore.exportDrawingJSON('category.Example')).toBe(before);

        const replaced = loadHrxArchive(archive, sortStore, drawingStore, {
            resolveDrawingConflict: () => 'keepImported'
        });
        expect(replaced.drawings[0].action).toBe('replaced');
        const saved = JSON.parse(drawingStore.exportDrawingJSON('category.Example'));
        expect(saved.rocqProof).toBe(importedProof);
        expect(saved.proofTrace).toEqual(payload.drawings[0].proofTrace);
    });
});

describe('HRX algebraic structures', () => {
    function archiveWithStructures(structures: unknown): string {
        const sections = parseHrx(EXAMPLE).sections;
        const names = Array.isArray(structures)
            ? new Set((structures as Array<any>).map((s: any) => s?.name))
            : new Set<string>();
        if (!names.has('category')) {
            for (const key of Array.from(sections.keys())) {
                if (key.startsWith('category/')) sections.delete(key);
            }
        }
        sections.set('structures.json', JSON.stringify(structures));
        return serializeHrx(sections);
    }

    it('exports the structure for exported drawings', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);

        const sections = parseHrx(exportHrx(['category.Example'], sortStore, drawingStore)).sections;
        expect(JSON.parse(sections.get('structures.json')!)).toEqual([
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    }
                ]
            }
        ]);
    });

    it('exports selected drawing structures verbatim', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        drawingStore.setStructure({ name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] });
        drawingStore.setStructure({ name: 'Empty' });

        const sections = parseHrx(exportHrx(['category.Example'], sortStore, drawingStore)).sections;
        expect(JSON.parse(sections.get('structures.json')!)).toEqual([
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    }
                ]
            }
        ]);
    });

    it('localizes same-structure dependency names on export and keeps them on round-trip', () => {
        const canonicalArchive = archiveWithStructures([
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    { name: 'Edge', data: { width: 'number' }, deps: { source: 'category.Vertex', target: 'Vertex' } },
                    {
                        name: 'Triangle',
                        data: {},
                        deps: { '1': 'category.Edge', '2': 'Edge', o: 'Edge' }
                    },
                    { name: 'testassoc', data: {}, deps: { triangle: 'category.Triangle' } }
                ]
            }
        ]);
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(canonicalArchive, sortStore, drawingStore);

        const category = drawingStore.getStructure('category')!;
        expect(category.sorts?.find(sort => sort.name === 'Edge')?.deps).toEqual({
            source: 'Vertex', target: 'Vertex'
        });
        expect(category.sorts?.find(sort => sort.name === 'Triangle')?.deps).toEqual({
            '1': 'Edge', '2': 'Edge', o: 'Edge'
        });
        expect(category.sorts?.find(sort => sort.name === 'testassoc')?.deps).toEqual({
            triangle: 'Triangle'
        });

        const exported = exportHrx(['category.Example'], sortStore, drawingStore);
        const exportedStructures = JSON.parse(parseHrx(exported).sections.get('structures.json')!) as Array<any>;
        const exportedCategory = exportedStructures.find(s => s.name === 'category');
        expect(exportedCategory.sorts.find((sort: any) => sort.name === 'testassoc').deps).toEqual({
            triangle: 'Triangle'
        });

        const roundTrip = loadHrxArchive(exported, sortStore, drawingStore);
        expect(roundTrip.structuresKept).toContain('category');
        expect(roundTrip.structuresReplaced).toEqual([]);
    });

    it('keeps cross-structure dependency prefixes when structures are stored', () => {
        const drawingStore = new DrawingStore();
        drawingStore.setStructure({
            name: 'category',
            sorts: [{ name: 'Uses', deps: { vertex: 'other.Vertex' } }]
        });

        expect(drawingStore.getStructure('category')?.sorts?.[0].deps).toEqual({
            vertex: 'other.Vertex'
        });
    });

    it('imports structures and round-trips them through export', () => {
        const archive = archiveWithStructures([
            { name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] },
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    }
                ]
            }
        ]);
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();

        const result = loadHrxArchive(archive, sortStore, drawingStore);

        expect(result.structuresAdded).toEqual(['Mono', 'category']);
        expect(result.structuresReplaced).toEqual([]);
        expect(result.structuresKept).toEqual([]);
        expect(drawingStore.getStructures()).toEqual([
            { name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] },
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    }
                ]
            }
        ]);

        const exported = parseHrx(exportHrx(['category.Example'], sortStore, drawingStore)).sections;
        expect(JSON.parse(exported.get('structures.json')!)).toEqual([
            {
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    }
                ]
            }
        ]);
    });

    it('adds, replaces, and keeps imported structures', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        drawingStore.setStructure({ name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] });
        drawingStore.setStructure({ name: 'Kept', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] });

        const result = loadHrxArchive(
            archiveWithStructures([
                { name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }, { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } }] },
                { name: 'Kept', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] },
                { name: 'New', sorts: [] }
            ]),
            sortStore,
            drawingStore
        );

        expect(result.structuresReplaced).toEqual(['Mono']);
        expect(result.structuresKept).toEqual(['Kept']);
        expect(result.structuresAdded).toEqual(['New']);
        expect(drawingStore.getStructure('Mono')).toEqual({ name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }, { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } }] });
    });

    it('previews which structures will be added, replaced, or kept', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        drawingStore.setStructure({ name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] });
        drawingStore.setStructure({ name: 'Kept', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] });

        const plan = analyseHrxArchive(
            archiveWithStructures([
                { name: 'Mono', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }, { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } }] },
                { name: 'Kept', sorts: [{ name: 'Vertex', data: { position: 'position' }, deps: {} }] },
                { name: 'New', sorts: [] }
            ]),
            sortStore,
            drawingStore
        );

        expect(plan.structures.map(s => ({ name: s.name, action: s.action }))).toEqual([
            { name: 'Mono', action: 'replace' },
            { name: 'Kept', action: 'keep' },
            { name: 'New', action: 'add' }
        ]);
    });

    it('rejects malformed structures.json sections', () => {
        const cases: Array<{ value: unknown; message: RegExp }> = [
            { value: { name: 'Mono' }, message: /must contain an array/ },
            { value: [{ name: '' }], message: /Invalid structure record/ },
            {
                value: [{ name: 'Mono' }, { name: 'Mono' }],
                message: /Duplicate structure 'Mono'/
            }
        ];

        for (const { value, message } of cases) {
            expect(() => analyseHrxArchive(
                archiveWithStructures(value),
                new SortStore(),
                new DrawingStore()
            )).toThrow(message);
        }
    });
});

describe('HRX import with substructure sort dependency aliases', () => {
    it('accepts own sort deps that use local substructure aliases', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();

        const plan = analyseHrxArchive(FIBRATION_DISPLAYED_DEP, sortStore, drawingStore);
        const validation = validateHrxPlan(plan, sortStore, drawingStore);

        expect(validation.hasErrors).toBe(false);
        expect(validation.sortErrors.filter(Boolean)).toEqual([]);
        const cartesian = plan.sorts.find(row => row.name === 'fibration.cartesian');
        expect(cartesian?.error).toBeUndefined();
        expect(cartesian?.deps).toEqual(['fibration.total.Edge']);
    });

    it('imports and materializes canonical substructure dependency names', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();

        const result = loadHrxArchive(FIBRATION_DISPLAYED_DEP, sortStore, drawingStore);

        expect(result.structuresAdded).toEqual(['category', 'fibration']);
        expect(sortStore.getSort('fibration.cartesian')?.dependencies).toEqual({
            edge: 'fibration.total.Edge'
        });
        expect(sortStore.getSort('fibration.total.Edge')).toBeDefined();
        expect(sortStore.getSort('fibration.base.Edge')).toBeDefined();
    });

    it('re-analysis after import does not report a false conflict', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();

        loadHrxArchive(FIBRATION_DISPLAYED_DEP, sortStore, drawingStore);
        const plan = analyseHrxArchive(FIBRATION_DISPLAYED_DEP, sortStore, drawingStore);
        const validation = validateHrxPlan(plan, sortStore, drawingStore);

        expect(validation.hasErrors).toBe(false);
        expect(validation.sortErrors.filter(Boolean)).toEqual([]);
        const cartesian = plan.sorts.find(row => row.name === 'fibration.cartesian');
        expect(cartesian?.error).toBeUndefined();
        expect(cartesian?.kind).toBe('existing');
        expect(cartesian?.decision).toBe('skip');
    });
});
