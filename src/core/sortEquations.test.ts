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
import { newSortStore, makeVertex, makeEdge, flatSortStore } from '../test-support/helpers.ts';
import {
    buildGlobalEqualityAdjacency,
    getDraftDependencyEquationViolations,
    globalEqualityPredicate,
    isDraftDependencyCompatible,
    isPathPickCandidateCompatible
} from './drawing/validation.ts';

function triangleEdges(drawing: Drawing): Record<string, Artefact> {
    const v = makeVertex(drawing, 'v');
    return {
        '1': makeEdge(drawing, 'e1', v, v),
        '2': makeEdge(drawing, 'e2', v, v),
        o: makeEdge(drawing, 'o', v, v)
    };
}

import type { StructureDefinition } from '../index.svelte.ts';

function triangleStructure(equations: string[] = [
    '1.source = o.source',
    '1.target = 2.source',
    '2.target = o.target'
]): StructureDefinition {
    return {
        name: 'category',
        sorts: [
            { name: 'Vertex', data: { position: 'position', label: 'string' }, deps: {} },
            { name: 'Edge', data: { width: 'number', label: 'string' }, deps: { source: 'Vertex', target: 'Vertex' } },
            {
                name: 'Triangle',
                deps: { '1': 'Edge', '2': 'Edge', o: 'Edge' },
                equations
            }
        ]
    };
}

function makeTriangleStore(equations?: string[]): { sortStore: SortStore; drawingStore: DrawingStore } {
    const sortStore = new SortStore();
    const drawingStore = new DrawingStore();
    drawingStore.setStructure(triangleStructure(equations));
    drawingStore.syncStructureSorts(sortStore);
    return { sortStore, drawingStore };
}

function triangleHrx(): string {
    const { sortStore, drawingStore } = makeTriangleStore();
    const drawing = new Drawing(sortStore);
    const v = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');
    const e1 = drawing.newArtefact('category.Edge', { source: v, target: v }, { width: 2, label: 'e1' }, 'root');
    const e2 = drawing.newArtefact('category.Edge', { source: v, target: v }, { width: 2, label: 'e2' }, 'root');
    const e3 = drawing.newArtefact('category.Edge', { source: v, target: v }, { width: 2, label: 'o' }, 'root');
    drawing.newArtefact('category.Triangle', { '1': e1, '2': e2, o: e3 }, {}, 'root');
    drawingStore.addDrawing('TriangleDrawing', drawing, 'category');
    return exportHrx(['category.TriangleDrawing'], sortStore, drawingStore);
}

function removeTriangleEquations(hrx: string): string {
    const sections = parseHrx(hrx).sections;
    const structures = JSON.parse(sections.get('structures.json')!) as Array<{
        name: string;
        sorts?: Array<{ name: string; equations?: string[] }>;
    }>;
    delete structures[0].sorts!.find(record => record.name === 'Triangle')!.equations;
    sections.set('structures.json', `${JSON.stringify(structures, null, 2)}\n`);
    return serializeHrx(sections);
}

describe('sort equations', () => {

    it('checks draft dependency compatibility with partial global equality closure', () => {
        const { sortStore } = makeTriangleStore();
        const drawing = new Drawing(sortStore);
        const a = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        const b = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
        const c = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'c' }, 'root');
        const d = drawing.newArtefact('category.Vertex', {}, { position: [0, 100], label: 'd' }, 'root');

        const e1 = drawing.newArtefact('category.Edge', { source: a, target: b }, { width: 2, label: 'e1' }, 'root');
        const e2ok = drawing.newArtefact('category.Edge', { source: b, target: c }, { width: 2, label: 'e2ok' }, 'root');
        const e2bad = drawing.newArtefact('category.Edge', { source: d, target: c }, { width: 2, label: 'e2bad' }, 'root');
        const ook = drawing.newArtefact('category.Edge', { source: a, target: c }, { width: 2, label: 'ook' }, 'root');
        const obadSource = drawing.newArtefact('category.Edge', { source: d, target: c }, { width: 2, label: 'obadSource' }, 'root');
        const obadTarget = drawing.newArtefact('category.Edge', { source: a, target: d }, { width: 2, label: 'obadTarget' }, 'root');

        // After picking 1, 2 is constrained by 1.target = 2.source.
        expect(isDraftDependencyCompatible(drawing, 'category.Triangle', { '1': e1 }, '2', e2ok)).toBe(true);
        const bad2 = getDraftDependencyEquationViolations(drawing, 'category.Triangle', { '1': e1 }, '2', e2bad);
        expect(bad2.length).toBeGreaterThan(0);
        expect(bad2[0]).toContain('1.target = 2.source');

        // o is constrained by 1.source = o.source; once 2 is picked also by 2.target = o.target.
        expect(isDraftDependencyCompatible(drawing, 'category.Triangle', { '1': e1 }, 'o', ook)).toBe(true);
        expect(getDraftDependencyEquationViolations(drawing, 'category.Triangle', { '1': e1 }, 'o', obadSource)[0]).toContain('1.source = o.source');
        expect(isDraftDependencyCompatible(drawing, 'category.Triangle', { '1': e1, '2': e2ok }, 'o', ook)).toBe(true);
        expect(getDraftDependencyEquationViolations(drawing, 'category.Triangle', { '1': e1, '2': e2ok }, 'o', obadTarget)[0]).toContain('2.target = o.target');

        // Unresolved endpoint (dep not picked yet) => not constrained by that equation.
        expect(isDraftDependencyCompatible(drawing, 'category.Triangle', {}, 'o', obadTarget)).toBe(true);
    });

    it('uses global equality proofs for draft dependency compatibility (not draft layer)', () => {
        const { sortStore } = makeTriangleStore();
        const drawing = new Drawing(sortStore);
        const a = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        const a2 = drawing.newArtefact('category.Vertex', {}, { position: [1, 1], label: 'a2' }, 'root');
        const b = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
        const c = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'c' }, 'root');
        // Equality is in root layer, but candidate checking should still see it regardless of draft layer.
        drawing.newEqualityArtefact([a, a2], 'root');

        const e1 = drawing.newArtefact('category.Edge', { source: a, target: b }, { width: 2, label: 'e1' }, 'root');
        const e2ok = drawing.newArtefact('category.Edge', { source: b, target: c }, { width: 2, label: 'e2ok' }, 'root');
        const oViaA2 = drawing.newArtefact('category.Edge', { source: a2, target: c }, { width: 2, label: 'oViaA2' }, 'root');

        const adj = buildGlobalEqualityAdjacency(drawing);
        expect(isDraftDependencyCompatible(drawing, 'category.Triangle', { '1': e1, '2': e2ok }, 'o', oViaA2, { adjacency: adj })).toBe(true);
    });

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
        )).toThrow(/depth >= 2/);
    });

    it('accepts non-leaf endpoint paths and enforces their equality', () => {
        const sortStore = newSortStore();
        // Endpoints are Edge artefacts (non-leaf: Edge depends on source/target).
        sortStore.newSort(
            'SharedEdge',
            { t1: 'category.Triangle', t2: 'category.Triangle' },
            {},
            () => null,
            undefined,
            ['t1.o = t2.1']
        );
        const def = sortStore.getSort('SharedEdge')!;
        expect(def.equations[0].paths).toEqual([['t1', 'o'], ['t2', '1']]);

        const bad = new Drawing(sortStore);
        const v = makeVertex(bad, 'v');
        const w = makeVertex(bad, 'w');
        const tri1 = bad.newArtefact('category.Triangle', {
            '1': makeEdge(bad, 't1-1', v, w),
            '2': makeEdge(bad, 't1-2', w, v),
            o: makeEdge(bad, 't1-o', v, v)
        }, {}, 'root');
        const tri2 = bad.newArtefact('category.Triangle', {
            '1': makeEdge(bad, 't2-1', v, w), // different artefact than t1.o
            '2': makeEdge(bad, 't2-2', w, v),
            o: makeEdge(bad, 't2-o', v, v)
        }, {}, 'root');
        expect(() => bad.newArtefact('SharedEdge', { t1: tri1, t2: tri2 }, {}, 'root'))
            .toThrow(/violates equation 't1.o = t2.1'/);

        const good = new Drawing(sortStore);
        const gv = makeVertex(good, 'gv');
        const gw = makeVertex(good, 'gw');
        const shared = makeEdge(good, 'shared', gv, gw);
        const gtri1 = good.newArtefact('category.Triangle', {
            '1': makeEdge(good, 'g1-1', gv, gw),
            '2': makeEdge(good, 'g1-2', gw, gw),
            o: shared
        }, {}, 'root');
        const gtri2 = good.newArtefact('category.Triangle', {
            '1': shared,
            '2': makeEdge(good, 'g2-2', gw, gw),
            o: makeEdge(good, 'g2-o', gv, gw)
        }, {}, 'root');
        expect(good.newArtefact('SharedEdge', { t1: gtri1, t2: gtri2 }, {}, 'root')).toBeDefined();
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
        const structures = JSON.parse(parseHrx(hrx).sections.get('structures.json')!) as Array<{
            name: string;
            sorts: Array<{ name: string; equations?: string[] }>;
        }>;
        expect(structures[0].sorts.find(record => record.name === 'Triangle')!.equations).toEqual([
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target'
        ]);

        const freshSorts = new SortStore();
        const freshDrawings = new DrawingStore();
        const loaded = loadHrxArchive(hrx, freshSorts, freshDrawings);
        expect(loaded.sortsAdded).toContain('category.Triangle');
        expect(freshSorts.getSort('category.Triangle')!.equations).toHaveLength(3);

        const legacySorts = new SortStore();
        legacySorts.newSort('category.Vertex', {}, { position: 'position', label: 'string' }, () => null);
        legacySorts.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number', label: 'string' }, () => null);
        legacySorts.newSort('category.Triangle', { '1': 'category.Edge', '2': 'category.Edge', o: 'category.Edge' }, {}, () => null);
        expect(() => loadHrxArchive(hrx, legacySorts, new DrawingStore()))
            .toThrow(/different dependencies, data fields, or equations/);
    });

    it('asks before keeping stronger equations when an imported sort declares fewer', () => {
        const sections = parseHrx(removeTriangleEquations(triangleHrx())).sections;
        sections.set('js/cancelProbe.js', 'return 1;\n');
        const archive = serializeHrx(sections);

        const asked: Array<{ name: string; existing: string[]; imported: string[] }> = [];
        const { sortStore: acceptedSorts, drawingStore: acceptedDrawingStore } = makeTriangleStore();
        const accepted = loadHrxArchive(archive, acceptedSorts, acceptedDrawingStore, {
            resolveSortEquationConflict: (name, existing, imported) => {
                asked.push({ name, existing, imported });
                return true;
            }
        });
        expect(asked).toEqual([{
            name: 'category.Triangle',
            existing: [
                '1.source = o.source',
                '1.target = 2.source',
                '2.target = o.target'
            ],
            imported: []
        }]);
        expect(accepted.sortsKeptWithExistingEquations).toEqual(['category.Triangle']);
        expect(accepted.modulesAdded).toContain('cancelProbe');
        expect(acceptedSorts.getModuleSource('cancelProbe')).toBeDefined();
        expect(acceptedSorts.getSort('category.Triangle')!.equations.map(equation => equation.raw)).toEqual([
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target'
        ]);

        const { sortStore: cancelledSorts, drawingStore: cancelledDrawingStore } = makeTriangleStore();
        let prompts = 0;
        expect(() => loadHrxArchive(archive, cancelledSorts, cancelledDrawingStore, {
            resolveSortEquationConflict: () => {
                prompts++;
                return false;
            }
        })).toThrow(/Import cancelled: sort 'category.Triangle' declares fewer equations/);
        expect(prompts).toBe(1);
        expect(cancelledSorts.getModuleSource('cancelProbe')).toBeUndefined();

        const { sortStore: unhandledSorts, drawingStore: unhandledDrawingStore } = makeTriangleStore();
        expect(() => loadHrxArchive(archive, unhandledSorts, unhandledDrawingStore))
            .toThrow(/declares fewer equations/);
    });

    it('treats chained and pairwise equations as equivalent without prompting', () => {
        const makeChainStore = (equations: string[]) => {
            const ss = new SortStore();
            const ds = new DrawingStore();
            ds.setStructure({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position', label: 'string' }, deps: {} },
                    { name: 'Edge', data: { width: 'number', label: 'string' }, deps: { source: 'Vertex', target: 'Vertex' } },
                    { name: 'Chain', deps: { a: 'Edge', b: 'Edge', c: 'Edge' }, equations }
                ]
            });
            ds.syncStructureSorts(ss);
            return { ss, ds };
        };

        const { ss: archiveSorts, ds: archiveStore } = makeChainStore(['a.source = b.source = c.source']);
        archiveSorts.setSortSource('category.Chain', { drawBody: 'return null;', requires: [] });
        const archiveDrawing = new Drawing(archiveSorts);
        const v = archiveDrawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');
        archiveDrawing.newArtefact('category.Chain', {
            a: archiveDrawing.newArtefact('category.Edge', { source: v, target: v }, { width: 2, label: 'a' }, 'root'),
            b: archiveDrawing.newArtefact('category.Edge', { source: v, target: v }, { width: 2, label: 'b' }, 'root'),
            c: archiveDrawing.newArtefact('category.Edge', { source: v, target: v }, { width: 2, label: 'c' }, 'root')
        }, {}, 'root');
        archiveStore.addDrawing('ChainDrawing', archiveDrawing, 'category');
        const archive = exportHrx(['category.ChainDrawing'], archiveSorts, archiveStore);

        const { ss: workspace, ds: workspaceStore } = makeChainStore(['a.source = b.source', 'b.source = c.source']);
        let prompts = 0;
        const result = loadHrxArchive(archive, workspace, workspaceStore, {
            resolveSortEquationConflict: () => {
                prompts++;
                return true;
            }
        });
        expect(prompts).toBe(0);
        expect(result.sortsKept).toContain('category.Chain');
        expect(result.sortsKeptWithExistingEquations).toEqual([]);
        expect(workspace.getSort('category.Chain')!.equations.map(equation => equation.raw)).toEqual([
            'a.source = b.source',
            'b.source = c.source'
        ]);
    });

    it('still rejects imported sorts with stronger or incompatible equations', () => {
        const { sortStore, drawingStore } = makeTriangleStore([]);
        let prompts = 0;
        expect(() => loadHrxArchive(triangleHrx(), sortStore, drawingStore, {
            resolveSortEquationConflict: () => {
                prompts++;
                return true;
            }
        })).toThrow(/different dependencies, data fields, or equations/);
        expect(prompts).toBe(0);
    });

    it('rejects an imported drawing that breaks equations kept from the existing sort', () => {
        const { sortStore: sourceSorts, drawingStore: sourceStore } = makeTriangleStore([]);
        const drawing = new Drawing(sourceSorts);
        const a = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        const b = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'b' }, 'root');
        const c = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'c' }, 'root');
        drawing.newArtefact('category.Triangle', {
            '1': drawing.newArtefact('category.Edge', { source: a, target: c }, { width: 2, label: 'ac' }, 'root'),
            '2': drawing.newArtefact('category.Edge', { source: c, target: b }, { width: 2, label: 'cb' }, 'root'),
            o: drawing.newArtefact('category.Edge', { source: b, target: a }, { width: 2, label: 'ba' }, 'root')
        }, {}, 'root');
        sourceStore.addDrawing('InvalidTriangle', drawing, 'category');
        const archive = exportHrx(['category.InvalidTriangle'], sourceSorts, sourceStore);

        const { sortStore: targetSorts, drawingStore: targetStore } = makeTriangleStore();
        expect(() => loadHrxArchive(archive, targetSorts, targetStore, {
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

    it('exports Rocq headers for non-leaf endpoint equations by unifying implied components', () => {
        const sortStore = flatSortStore();
        // SharedEdge equates two non-leaf Edge endpoints (t1.o = t2.1).
        // This implies t1.o.source=t2.1.source and t1.o.target=t2.1.target.
        sortStore.newSort('SharedEdge', { t1: 'Triangle', t2: 'Triangle' }, {}, () => null, undefined, [
            't1.o = t2.1'
        ]);
        const drawingStore = new DrawingStore();
        drawingStore.addDrawing('D', new Drawing(sortStore), 'category');
        const code = exportDrawingsToRocq(drawingStore.getAllDrawings(), sortStore);

        // The shared edge (t1.o / t2.1) and its endpoints must be unified.
        expect(code).toContain('Parameter SharedEdge :');
        // Unified shared edge binder (t1_o) is present.
        expect(code).toMatch(/`\(t1_o : Edge /);
        // t2.1 must NOT get its own independent edge binder (it is unified with t1_o).
        expect(code).not.toMatch(/`\(t2_1 : Edge/);
        // Implied component unification: t2.1.source/target are unified with t1.o.source/target,
        // so no separate t2_1_source / t2_1_target generalized binders.
        expect(code).not.toMatch(/`\(t2_1_source : Vertex\)/);
        expect(code).not.toMatch(/`\(t2_1_target : Vertex\)/);
        // The t2 triangle uses t1_o in place of t2_1.
        expect(code).toMatch(/Triangle t1_o t2_2 t2_o/);
    });

    it('round-trips non-leaf equations through HRX', () => {
        const sortStore = new SortStore();
        const drawingStore = new DrawingStore();
        drawingStore.setStructure({
            name: 'category',
            sorts: [
                { name: 'Vertex', data: { position: 'position', label: 'string' }, deps: {} },
                { name: 'Edge', data: { width: 'number', label: 'string' }, deps: { source: 'Vertex', target: 'Vertex' } },
                { name: 'Triangle', deps: { '1': 'Edge', '2': 'Edge', o: 'Edge' }, equations: ['1.source = o.source', '1.target = 2.source', '2.target = o.target'] },
                { name: 'SharedEdge', deps: { t1: 'Triangle', t2: 'Triangle' }, equations: ['t1.o = t2.1'] }
            ]
        });
        drawingStore.syncStructureSorts(sortStore);
        sortStore.setSortSource('category.SharedEdge', { drawBody: 'return null;', requires: [] });

        const drawing = new Drawing(sortStore);
        const v = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');
        const w = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'w' }, 'root');
        const shared = drawing.newArtefact('category.Edge', { source: v, target: w }, { width: 2, label: 'shared' }, 'root');
        const e1 = drawing.newArtefact('category.Edge', { source: v, target: w }, { width: 2, label: 'e1' }, 'root');
        const e2 = drawing.newArtefact('category.Edge', { source: w, target: w }, { width: 2, label: 'e2' }, 'root');
        const e3 = drawing.newArtefact('category.Edge', { source: v, target: w }, { width: 2, label: 'e3' }, 'root');
        const e4 = drawing.newArtefact('category.Edge', { source: w, target: w }, { width: 2, label: 'e4' }, 'root');
        const t1 = drawing.newArtefact('category.Triangle', { '1': e1, '2': e2, o: shared }, {}, 'root');
        const t2 = drawing.newArtefact('category.Triangle', { '1': shared, '2': e4, o: e3 }, {}, 'root');
        drawing.newArtefact('category.SharedEdge', { t1, t2 }, {}, 'root');
        drawingStore.addDrawing('D', drawing, 'category');

        const hrx = exportHrx(['category.D'], sortStore, drawingStore);
        const structures = JSON.parse(parseHrx(hrx).sections.get('structures.json')!) as Array<{
            name: string; sorts: Array<{ name: string; equations?: string[] }>;
        }>;
        expect(structures[0].sorts.find(s => s.name === 'SharedEdge')?.equations).toEqual(['t1.o = t2.1']);

        const freshSorts = new SortStore();
        const freshDrawings = new DrawingStore();
        const loaded = loadHrxArchive(hrx, freshSorts, freshDrawings);
        expect(loaded.sortsAdded).toContain('category.SharedEdge');
        expect(freshSorts.getSort('category.SharedEdge')!.equations.map(e => e.raw)).toEqual(['t1.o = t2.1']);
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

describe('chain path pick contiguity', () => {
    const meta = {
        chainSortName: 'category.Path',
        contentSortName: 'category.Edge',
        extremalSortName: 'category.Vertex',
        leftDepKey: 'source',
        rightDepKey: 'target'
    };

    it('filters candidates by sort and endpoint contiguity', () => {
        const { sortStore } = makeTriangleStore();
        const drawing = new Drawing(sortStore);
        const edge = (label: string, source: Artefact, target: Artefact) =>
            drawing.newArtefact('category.Edge', { source, target }, { width: 2, label }, 'root');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const v3 = makeVertex(drawing, 'v3');
        const x1 = makeVertex(drawing, 'x1');
        const e1 = edge('e1', v1, v2);
        const eBad = edge('eBad', x1, v3);
        const eOk = edge('eOk', v2, v3);

        // The first element may be any valid path element; other sorts are rejected.
        expect(isPathPickCandidateCompatible(drawing, meta, [], e1)).toBe(true);
        expect(isPathPickCandidateCompatible(drawing, meta, [], v1)).toBe(false);

        expect(isPathPickCandidateCompatible(drawing, meta, [e1], eBad)).toBe(false);
        expect(isPathPickCandidateCompatible(drawing, meta, [e1], eOk)).toBe(true);
    });

    it('accepts an endpoint proved equal by an equality outside the draft layer', () => {
        const { sortStore } = makeTriangleStore();
        const drawing = new Drawing(sortStore);
        drawing.addLayer('otherRoot', 'Other Root', null, '#000000', false);
        const vertex = (label: string, y = 0) =>
            drawing.newArtefact('category.Vertex', {}, { position: [0, y], label }, 'otherRoot');
        const edge = (label: string, source: Artefact, target: Artefact) =>
            drawing.newArtefact('category.Edge', { source, target }, { width: 2, label }, 'otherRoot');
        const v1 = vertex('v1');
        const v2 = vertex('v2');
        const v2Alt = vertex('v2Alt', 20);
        const v3 = vertex('v3');
        drawing.newEqualityArtefact([v2, v2Alt], 'otherRoot');
        const e1 = edge('e1', v1, v2);
        const e2 = edge('e2', v2Alt, v3);

        expect(drawing.areEqual(v2, v2Alt, 'root')).toBe(false);
        const adjacency = buildGlobalEqualityAdjacency(drawing);
        expect(isPathPickCandidateCompatible(drawing, meta, [e1], e2, { adjacency })).toBe(true);
        expect(globalEqualityPredicate(adjacency)(v2, v2Alt)).toBe(true);
    });
});
