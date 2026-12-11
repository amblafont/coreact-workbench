import { describe, expect, it } from 'vitest';
import {
    Drawing,
    DrawingStore,
    SortStore,
    applySecondOrderRule,
    findFirstOrderRuleApplications,
    findSecondOrderRuleApplications,
    type Artefact
} from '../index.svelte.ts';
import { exportDrawingsToRocq } from '../rocq_export.ts';
import { parseHrx, serializeHrx } from '../hrx/codec.ts';
import { exportHrx } from '../hrx/export.ts';
import { loadHrxArchive } from '../hrx/load.ts';
import { newSortStore, makeVertex, makeEdge } from '../test-support/helpers.ts';

function triangleEdges(drawing: Drawing): Record<string, Artefact> {
    const v = makeVertex(drawing, 'v');
    return {
        '1': makeEdge(drawing, 'e1', v, v),
        '2': makeEdge(drawing, 'e2', v, v),
        o: makeEdge(drawing, 'o', v, v)
    };
}

// The HRX equation-conflict checks below apply to sorts declared outside any
// structure, which are exported through the flat `sorts.json` layout.
function flatSortStore(): SortStore {
    const sortStore = new SortStore();
    sortStore.newSort('Vertex', {}, { position: 'position' }, () => null);
    sortStore.newSort('Edge', { source: 'Vertex', target: 'Vertex' }, { width: 'number' }, () => null);
    sortStore.newSort('Triangle', { '1': 'Edge', '2': 'Edge', o: 'Edge' }, {}, () => null, undefined, [
        '1.source = o.source',
        '1.target = 2.source',
        '2.target = o.target'
    ]);
    return sortStore;
}

function flatVertex(drawing: Drawing, label: string): Artefact {
    return drawing.newArtefact('Vertex', {}, { position: [0, 0], label }, 'root');
}

function flatEdge(drawing: Drawing, label: string, source: Artefact, target: Artefact): Artefact {
    return drawing.newArtefact('Edge', { source, target }, { width: 2, label }, 'root');
}

function flatTriangleEdges(drawing: Drawing): Record<string, Artefact> {
    const v = flatVertex(drawing, 'v');
    return {
        '1': flatEdge(drawing, 'e1', v, v),
        '2': flatEdge(drawing, 'e2', v, v),
        o: flatEdge(drawing, 'o', v, v)
    };
}

function triangleHrx(): string {
    const sortStore = flatSortStore();
    const drawing = new Drawing(sortStore);
    drawing.newArtefact('Triangle', flatTriangleEdges(drawing), {}, 'root');
    const drawingStore = new DrawingStore();
    drawingStore.addDrawing('TriangleDrawing', drawing, 'category');
    return exportHrx(['TriangleDrawing'], sortStore, drawingStore);
}

function removeTriangleEquations(hrx: string): string {
    const sections = parseHrx(hrx).sections;
    const records = JSON.parse(sections.get('sorts.json')!) as Array<{ name: string; equations?: string[] }>;
    delete records.find(record => record.name === 'Triangle')!.equations;
    sections.set('sorts.json', `${JSON.stringify(records, null, 2)}\n`);
    return serializeHrx(sections);
}

describe('sort equations', () => {
    it('parses n-ary and chained equations when the sort is declared', () => {
        const sortStore = newSortStore();
        const triangle = sortStore.getSort('category.Triangle')!;
        expect(triangle.equations.map(eq => eq.raw)).toEqual([
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target'
        ]);
        expect(triangle.equations[0].paths).toEqual([['1', 'source'], ['o', 'source']]);

        sortStore.newSort(
            'Chain',
            { a: 'category.Edge', b: 'category.Edge', c: 'category.Edge' },
            {},
            () => null,
            undefined,
            ['a.source = b.source = c.source']
        );
        expect(sortStore.getSort('Chain')!.equations[0].paths).toHaveLength(3);

        expect(() => sortStore.newSort(
            'BadPath', { a: 'category.Edge' }, {}, () => null, undefined, ['a.missing = a.source']
        )).toThrow(/unknown dependency 'missing'/);
        expect(() => sortStore.newSort(
            'BadDepth', { a: 'category.Edge' }, {}, () => null, undefined, ['a = a.source']
        )).toThrow(/must end at a dependency with no dependencies/);
    });

    it('rejects triangles whose endpoints are not provably equal, and accepts those that are', () => {
        const strict = makeDrawingForSorts();
        const a = makeVertex(strict, 'a');
        const b = makeVertex(strict, 'b');
        const c = makeVertex(strict, 'c');
        const invalid = {
            '1': makeEdge(strict, 'ac', a, c),
            '2': makeEdge(strict, 'cb', c, b),
            o: makeEdge(strict, 'ba', b, a)
        };
        expect(() => strict.newArtefact('category.Triangle', invalid, {}, 'root'))
            .toThrow(/violates equation '1.source = o.source'/);

        const provable = makeDrawingForSorts();
        const x = makeVertex(provable, 'x');
        const y = makeVertex(provable, 'y');
        const z = makeVertex(provable, 'z');
        provable.newEqualityArtefact([x, y], 'root');
        expect(provable.newArtefact('category.Triangle', {
            '1': makeEdge(provable, 'xz', x, z),
            '2': makeEdge(provable, 'zy', z, y),
            o: makeEdge(provable, 'yx', y, x)
        }, {}, 'root')).toBeDefined();
    });

    it('validates deep paths through dependency sorts', () => {
        const sortStore = newSortStore();
        sortStore.newSort('Wrap', { t: 'category.Triangle' }, {}, () => null, undefined, [
            't.1.source = t.o.source = t.2.target'
        ]);
        const drawing = new Drawing(sortStore);

        const bad = makeVertex(drawing, 'bad');
        const other = makeVertex(drawing, 'other');
        const badTriangle = drawing.newArtefact('category.Triangle', {
            '1': makeEdge(drawing, 'bad1', bad, other),
            '2': makeEdge(drawing, 'bad2', other, other),
            o: makeEdge(drawing, 'bado', other, bad)
        }, {}, 'root', false);
        expect(() => drawing.newArtefact('Wrap', { t: badTriangle }, {}, 'root'))
            .toThrow(/violates equation 't.1.source = t.o.source = t.2.target'/);

        const goodTriangle = drawing.newArtefact('category.Triangle', triangleEdges(drawing), {}, 'root');
        expect(drawing.newArtefact('Wrap', { t: goodTriangle }, {}, 'root')).toBeDefined();
    });

    it('rolls back mutations that break an existing equation', () => {
        const drawing = makeDrawingForSorts();
        const x = makeVertex(drawing, 'x');
        const y = makeVertex(drawing, 'y');
        const z = makeVertex(drawing, 'z');
        const w = makeVertex(drawing, 'w');
        const xy = drawing.newEqualityArtefact([x, y], 'root');
        const zw = drawing.newEqualityArtefact([z, w], 'root');
        const triangle = drawing.newArtefact('category.Triangle', {
            '1': makeEdge(drawing, 'yz', y, z),
            '2': makeEdge(drawing, 'zw', z, w),
            o: makeEdge(drawing, 'xz', x, z)
        }, {}, 'root');

        expect(() => drawing.removeEqualityChild(xy, x)).toThrow(/violates equation/);
        expect(drawing.getArtefacts()).toContain(xy);
        expect(drawing.getArtefacts()).toContain(triangle);

        drawing.addLayer('child', 'Child', 'root');
        expect(() => drawing.setArtefactLayer(zw, 'child')).toThrow(/violates equation/);
        expect(zw.layerId).toBe('root');
    });

    it('round-trips equations through HRX and detects schema conflicts', () => {
        const hrx = triangleHrx();
        const records = JSON.parse(parseHrx(hrx).sections.get('sorts.json')!) as Array<{
            name: string;
            equations?: string[];
        }>;
        expect(records.find(record => record.name === 'Triangle')!.equations).toEqual([
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target'
        ]);

        const freshSorts = new SortStore();
        const freshDrawings = new DrawingStore();
        const loaded = loadHrxArchive(hrx, freshSorts, freshDrawings);
        expect(loaded.sortsAdded).toContain('Triangle');
        expect(freshSorts.getSort('Triangle')!.equations).toHaveLength(3);

        const legacySorts = new SortStore();
        legacySorts.newSort('Vertex', {}, { position: 'position' }, () => null);
        legacySorts.newSort('Edge', { source: 'Vertex', target: 'Vertex' }, {}, () => null);
        legacySorts.newSort('Triangle', { '1': 'Edge', '2': 'Edge', o: 'Edge' }, {}, () => null);
        expect(() => loadHrxArchive(hrx, legacySorts, new DrawingStore()))
            .toThrow(/different dependencies, data fields, or equations/);
    });

    it('asks before keeping stronger equations when an imported sort declares fewer', () => {
        const sections = parseHrx(removeTriangleEquations(triangleHrx())).sections;
        sections.set('js/cancelProbe.js', 'return 1;\n');
        const archive = serializeHrx(sections);

        const asked: Array<{ name: string; existing: string[]; imported: string[] }> = [];
        const acceptedSorts = flatSortStore();
        const accepted = loadHrxArchive(archive, acceptedSorts, new DrawingStore(), {
            resolveSortEquationConflict: (name, existing, imported) => {
                asked.push({ name, existing, imported });
                return true;
            }
        });
        expect(asked).toEqual([{
            name: 'Triangle',
            existing: [
                '1.source = o.source',
                '1.target = 2.source',
                '2.target = o.target'
            ],
            imported: []
        }]);
        expect(accepted.sortsKeptWithExistingEquations).toEqual(['Triangle']);
        expect(accepted.modulesAdded).toContain('cancelProbe');
        expect(acceptedSorts.getModuleSource('cancelProbe')).toBeDefined();
        expect(acceptedSorts.getSort('Triangle')!.equations.map(equation => equation.raw)).toEqual([
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target'
        ]);

        const cancelledSorts = flatSortStore();
        let prompts = 0;
        expect(() => loadHrxArchive(archive, cancelledSorts, new DrawingStore(), {
            resolveSortEquationConflict: () => {
                prompts++;
                return false;
            }
        })).toThrow(/Import cancelled: sort 'Triangle' declares fewer equations/);
        expect(prompts).toBe(1);
        expect(cancelledSorts.getModuleSource('cancelProbe')).toBeUndefined();

        expect(() => loadHrxArchive(archive, flatSortStore(), new DrawingStore()))
            .toThrow(/declares fewer equations/);
    });

    it('treats chained and pairwise equations as equivalent without prompting', () => {
        const deps = { a: 'Edge', b: 'Edge', c: 'Edge' };
        const archiveSorts = flatSortStore();
        archiveSorts.newSort('Chain', deps, {}, () => null, undefined, [
            'a.source = b.source = c.source'
        ]);
        archiveSorts.setSortSource('Chain', { drawBody: 'return null;', requires: [] });
        const archiveDrawing = new Drawing(archiveSorts);
        const v = flatVertex(archiveDrawing, 'v');
        archiveDrawing.newArtefact('Chain', {
            a: flatEdge(archiveDrawing, 'a', v, v),
            b: flatEdge(archiveDrawing, 'b', v, v),
            c: flatEdge(archiveDrawing, 'c', v, v)
        }, {}, 'root');
        const archiveStore = new DrawingStore();
        archiveStore.addDrawing('ChainDrawing', archiveDrawing, 'category');
        const archive = exportHrx(['ChainDrawing'], archiveSorts, archiveStore);

        const workspace = flatSortStore();
        workspace.newSort('Chain', deps, {}, () => null, undefined, [
            'a.source = b.source',
            'b.source = c.source'
        ]);
        let prompts = 0;
        const result = loadHrxArchive(archive, workspace, new DrawingStore(), {
            resolveSortEquationConflict: () => {
                prompts++;
                return true;
            }
        });
        expect(prompts).toBe(0);
        expect(result.sortsKept).toContain('Chain');
        expect(result.sortsKeptWithExistingEquations).toEqual([]);
        expect(workspace.getSort('Chain')!.equations.map(equation => equation.raw)).toEqual([
            'a.source = b.source',
            'b.source = c.source'
        ]);
    });

    it('still rejects imported sorts with stronger or incompatible equations', () => {
        const sortStore = flatSortStore();
        sortStore.getSort('Triangle')!.equations = [];
        let prompts = 0;
        expect(() => loadHrxArchive(triangleHrx(), sortStore, new DrawingStore(), {
            resolveSortEquationConflict: () => {
                prompts++;
                return true;
            }
        })).toThrow(/different dependencies, data fields, or equations/);
        expect(prompts).toBe(0);
    });

    it('rejects an imported drawing that breaks equations kept from the existing sort', () => {
        const sourceSorts = flatSortStore();
        sourceSorts.getSort('Triangle')!.equations = [];
        const drawing = new Drawing(sourceSorts);
        const a = flatVertex(drawing, 'a');
        const b = flatVertex(drawing, 'b');
        const c = flatVertex(drawing, 'c');
        drawing.newArtefact('Triangle', {
            '1': flatEdge(drawing, 'ac', a, c),
            '2': flatEdge(drawing, 'cb', c, b),
            o: flatEdge(drawing, 'ba', b, a)
        }, {}, 'root');
        const sourceStore = new DrawingStore();
        sourceStore.addDrawing('InvalidTriangle', drawing, 'category');
        const archive = exportHrx(['InvalidTriangle'], sourceSorts, sourceStore);

        expect(() => loadHrxArchive(archive, flatSortStore(), new DrawingStore(), {
            resolveSortEquationConflict: () => true
        })).toThrow(/violates equation/);
    });

    it('constrains rule matching and provability checks by sort equations', () => {
        const sortStore = newSortStore();

        const rule = new Drawing(sortStore);
        const rx = makeVertex(rule, 'rx');
        rule.newArtefact('category.Triangle', {
            '1': makeEdge(rule, 're1', rx, rx),
            '2': makeEdge(rule, 're2', rx, rx),
            o: makeEdge(rule, 'ro', rx, rx)
        }, {}, 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'conclusion-edge', rx, rx, 'conclusion');
        rule.setIsRule(true);

        const invalidHost = new Drawing(sortStore);
        const a = makeVertex(invalidHost, 'a');
        const b = makeVertex(invalidHost, 'b');
        const c = makeVertex(invalidHost, 'c');
        invalidHost.newArtefact('category.Triangle', {
            '1': makeEdge(invalidHost, 'ac', a, c),
            '2': makeEdge(invalidHost, 'cb', c, b),
            o: makeEdge(invalidHost, 'ba', b, a)
        }, {}, 'root', false);
        expect(findFirstOrderRuleApplications(rule, invalidHost, { flexible: true })).toHaveLength(0);

        invalidHost.newEqualityArtefact([a, b], 'root');
        invalidHost.newEqualityArtefact([a, c], 'root');
        expect(findFirstOrderRuleApplications(rule, invalidHost, { flexible: true })).toHaveLength(1);

        const provability = new Drawing(sortStore);
        const pa = makeVertex(provability, 'pa');
        const pb = makeVertex(provability, 'pb');
        const pc = makeVertex(provability, 'pc');
        provability.newArtefact('category.Triangle', {
            '1': makeEdge(provability, 'pac', pa, pc),
            '2': makeEdge(provability, 'pcb', pc, pb),
            o: makeEdge(provability, 'pba', pb, pa)
        }, {}, 'root', false);
        const px = makeVertex(provability, 'px');
        provability.addLayer('conclusion', 'Conclusion', 'root');
        provability.newArtefact('category.Triangle', {
            '1': makeEdge(provability, 'ce1', px, px),
            '2': makeEdge(provability, 'ce2', px, px),
            o: makeEdge(provability, 'co', px, px)
        }, {}, 'conclusion');
        expect(provability.checkLayerProvable('conclusion').provable).toBe(false);
    });

    it('exports unified Rocq headers, including nested sorts', () => {
        const sortStore = flatSortStore();
        sortStore.newSort('Wrap', { t: 'Triangle' }, {}, () => null, undefined, [
            't.1.source = t.o.source'
        ]);
        const drawingStore = new DrawingStore();
        drawingStore.addDrawing('D', new Drawing(sortStore), 'category');
        const code = exportDrawingsToRocq(drawingStore.getAllDrawings(), sortStore);

        expect(code).toContain(
            'Parameter Triangle : forall `(x1_source : Vertex) `(x1_target : Vertex) `(x2_target : Vertex), ' +
            'Edge x1_source x1_target -> Edge x1_target x2_target -> Edge x1_source x2_target -> Type.'
        );
        expect(code).toContain(
            'Parameter Wrap : forall `(t_1_source : Vertex) `(t_1_target : Vertex) `(t_1 : Edge t_1_source t_1_target) ' +
            '`(t_2_target : Vertex) `(t_2 : Edge t_1_target t_2_target) `(t_o : Edge t_1_source t_2_target), ' +
            'Triangle t_1 t_2 t_o -> Type.'
        );
    });

    it('applies a second-order rule whose premise equalities justify sort equations', () => {
        const scenario = buildAddIsoScenario(true);
        const applications = findSecondOrderRuleApplications(scenario.rule, scenario.host);
        expect(applications.length).toBeGreaterThan(0);

        const result = applySecondOrderRule(scenario.rule, scenario.host, applications[0]);
        expect(scenario.host.getArtefacts().some(a => a.sortName === 'isIso')).toBe(true);
        expect(result.derivedRules).toHaveLength(1);

        const derived = result.derivedRules[0].drawing;
        expect(derived.getArtefacts().some(a => a.sortName === 'category.Triangle')).toBe(true);
        expect(() => derived.validateDrawingEquations()).not.toThrow();
    });

    it('still rejects a second-order instance whose sort equations lack the premise equality', () => {
        const scenario = buildAddIsoScenario(false);
        const applications = findSecondOrderRuleApplications(scenario.rule, scenario.host);
        expect(applications.length).toBeGreaterThan(0);

        expect(() => applySecondOrderRule(scenario.rule, scenario.host, applications[0]))
            .toThrow(/violates equation '2\.target = o\.target'/);
    });
});

/** Minimal AddIso / IdIsIso scenario with a Triangle justified by a premise equality. */
function buildAddIsoScenario(withPremiseEquality: boolean): { rule: Drawing; host: Drawing } {
    const sortStore = newSortStore();
    sortStore.newSort('isIso', { arrow: 'category.Edge' }, {}, () => null);

    const rule = new Drawing(sortStore);
    const ra = makeVertex(rule, 'ra');
    const rb = makeVertex(rule, 'rb');
    const rf = makeEdge(rule, 'f', ra, rb);
    const rfStar = makeEdge(rule, 'f*', rb, ra);

    rule.addLayer('inverse', 'Inverse', 'root');
    rule.addLayer('inverse-goal', 'Inverse Goal', 'inverse');
    const raPrime = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: "ra'" }, 'inverse-goal');
    if (withPremiseEquality) {
        rule.newEqualityArtefact([ra, raPrime], 'inverse-goal');
    }
    const ida = makeEdge(rule, 'ida', ra, raPrime, 'inverse-goal');
    rule.newArtefact('category.Triangle', { '1': rf, '2': rfStar, o: ida }, { bend: 0 }, 'inverse-goal', withPremiseEquality);

    rule.addLayer('conclusion', 'Conclusion', 'root');
    rule.newArtefact('isIso', { arrow: rf }, {}, 'conclusion');
    rule.setIsRule(true);

    const host = new Drawing(sortStore);
    const ha = makeVertex(host, 'ha');
    const hb = makeVertex(host, 'hb');
    host.newEqualityArtefact([ha, hb], 'root');
    const hi = makeEdge(host, 'i', ha, hb);
    const hiStar = makeEdge(host, 'i*', hb, ha);
    host.newArtefact('category.isId', { arrow: hi }, {}, 'root');
    host.newArtefact('category.isId', { arrow: hiStar }, {}, 'root');
    host.addLayer('goal', 'Goal', 'root');
    host.newArtefact('isIso', { arrow: hi }, {}, 'goal');

    return { rule, host };
}

function makeDrawingForSorts(): Drawing {
    return new Drawing(newSortStore());
}
