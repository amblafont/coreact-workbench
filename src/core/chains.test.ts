import { describe, it, expect } from 'vitest';
import {
    Drawing,
    DrawingStore,
    SortStore,
    findFirstOrderRuleApplications,
    applyFirstOrderRule,
    type Artefact
} from '../index.svelte.ts';
import { normalizeStructureDefinition, materializeStructures } from './structures';
import { isChainPath, createChainPath, chainPathSummary } from './chainPaths';
import { sortHasDrawingImplementation } from './sorts';
import { exportDrawingsToRocq } from '../rocq_export';
import { exportHrx } from '../hrx/export';
import { loadHrxArchive } from '../hrx/load';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const rocqAvailable = ((): boolean => {
    try {
        const result = spawnSync('rocq', ['--version'], { encoding: 'utf8', timeout: 30000 });
        return result.status === 0;
    } catch {
        return false;
    }
})();

function setupChainSortStore(): SortStore {
    const sortStore = new SortStore();
    const structure = normalizeStructureDefinition({
        name: 'category',
        sorts: [
            {
                name: 'Vertex',
                data: { position: 'position' },
                deps: {}
            },
            {
                name: 'Edge',
                deps: { source: 'Vertex', target: 'Vertex' }
            },
            {
                name: 'Path',
                chain: {
                    content: 'Edge',
                    left: 'source',
                    right: 'target'
                }
            },
            {
                name: 'PathTriangle',
                deps: { f: 'Path', g: 'Path', h: 'Path' },
                equations: [
                    'f.left = h.left',
                    'f.right = g.left',
                    'g.right = h.right'
                ]
            }
        ]
    });
    materializeStructures([structure], sortStore);
    return sortStore;
}

describe('chain sorts', () => {
    describe('declaration and validation', () => {
        it('rejects deps, equations, data, or copyOf alongside chain in structure normalization', () => {
            expect(() => normalizeStructureDefinition({
                name: 'test',
                sorts: [{
                    name: 'Path',
                    deps: { source: 'Vertex' },
                    chain: { content: 'Edge', left: 'source', right: 'target' }
                }]
            })).toThrow(/cannot declare 'deps'/);

            expect(() => normalizeStructureDefinition({
                name: 'test',
                sorts: [{
                    name: 'Path',
                    equations: ['a = b'],
                    chain: { content: 'Edge', left: 'source', right: 'target' }
                }]
            })).toThrow(/cannot declare 'equations'/);

            expect(() => normalizeStructureDefinition({
                name: 'test',
                sorts: [{
                    name: 'Path',
                    data: { width: 'number' },
                    chain: { content: 'Edge', left: 'source', right: 'target' }
                }]
            })).toThrow(/cannot declare 'data'/);
        });

        it('rejects chain declarations with missing or empty fields', () => {
            expect(() => normalizeStructureDefinition({
                name: 'test',
                sorts: [{
                    name: 'Path',
                    chain: { content: '', left: 'source', right: 'target' }
                }]
            })).toThrow(/requires non-empty 'content', 'left' and 'right'/);
        });

        it('rejects if content sort dependencies do not resolve to the same extremal sort', () => {
            const sortStore = new SortStore();
            sortStore.newSort('Vertex', {}, {}, () => null);
            sortStore.newSort('Other', {}, {}, () => null);
            sortStore.newSort('Edge', { source: 'Vertex', target: 'Other' }, {}, () => null);

            expect(() => {
                sortStore.newSort('Path', { left: 'Vertex', right: 'Other' }, {}, () => null, undefined, [], {
                    contentSortName: 'Edge',
                    leftDepKey: 'source',
                    rightDepKey: 'target'
                });
            }).toThrow(/same extremal sort/);
        });

        it('materializes chain sort with derived left and right dependencies of the extremal sort', () => {
            const sortStore = setupChainSortStore();
            const pathDef = sortStore.getSort('category.Path');
            expect(pathDef).toBeDefined();
            expect(pathDef!.chain).toBeDefined();
            expect(pathDef!.chain!.contentSortName).toBe('category.Edge');
            expect(pathDef!.chain!.extremalSortName).toBe('category.Vertex');
            expect(pathDef!.dependencies).toEqual({
                left: 'category.Vertex',
                right: 'category.Vertex'
            });
            expect(pathDef!.equations).toEqual([]);
        });

        it('disallows declaring equations on a chain sort', () => {
            const sortStore = setupChainSortStore();
            expect(() => {
                sortStore.setSortEquations('category.Path', ['left = right']);
            }).toThrow(/Chain sort 'category.Path' cannot declare equations/);
        });
    });

    describe('artefact creation and default label', () => {
        it('defaults label to "..." when created without an explicit label', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const p = drawing.newArtefact('category.Path', { left: v1, right: v2 }, {}, 'root');
            expect(p.data.label).toBe('...');
        });

        it('preserves an explicit label if provided', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const p = drawing.newArtefact('category.Path', { left: v1, right: v2 }, { label: 'myPath' }, 'root');
            expect(p.data.label).toBe('myPath');
        });
    });

    describe('equality rejection', () => {
        it('rejects Equality artefacts connecting chain artefacts', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const p1 = drawing.newArtefact('category.Path', { left: v1, right: v2 }, {}, 'root');
            const p2 = drawing.newArtefact('category.Path', { left: v1, right: v2 }, {}, 'root');

            expect(() => {
                drawing.newEqualityArtefact([p1, p2], 'root');
            }).toThrow(/Equalities involving chain artefacts or chain paths/);
        });

        it('rejects Equality artefacts connecting chain paths', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const e = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, {}, 'root');
            const path1 = createChainPath([e], sortStore.getSort('category.Path')!.chain!);
            const path2 = createChainPath([e], sortStore.getSort('category.Path')!.chain!);

            expect(() => {
                drawing.newEqualityArtefact([path1, path2], 'root');
            }).toThrow(/Equalities involving chain artefacts or chain paths/);
        });
    });

    describe('ChainPath and dependency consumption', () => {
        it('allows creating an artefact with a ChainPath dependency', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0] }, 'root');
            const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, {}, 'root');
            const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, {}, 'root');
            const e3 = drawing.newArtefact('category.Edge', { source: v1, target: v3 }, {}, 'root');

            const pathF = createChainPath([e1, e2], sortStore.getSort('category.Path')!.chain!);
            expect(chainPathSummary(pathF)).toBe('category.Edge → category.Edge');
            expect(pathF.dependencies.left).toBe(v1);
            expect(pathF.dependencies.right).toBe(v3);

            const pathG = createChainPath([e3], sortStore.getSort('category.Path')!.chain!);
            // PathTriangle: f.left = h.left, f.right = g.left, g.right = h.right
            // Let's set f: v1->v3, g: v3->v3 (with loop), h: v1->v3
            const loop = drawing.newArtefact('category.Edge', { source: v3, target: v3 }, {}, 'root');
            const pathLoop = createChainPath([loop], sortStore.getSort('category.Path')!.chain!);

            const tri = drawing.newArtefact('category.PathTriangle', {
                f: pathF,
                g: pathLoop,
                h: pathG
            }, {}, 'root');
            expect(tri).toBeDefined();
            expect(tri.dependencies.f).toBe(pathF);
        });
    });

    describe('HRX and drawingStore serialization', () => {
        it('serializes a chain dependency as a list of artefact IDs and hydrates it back', () => {
            const sortStore = setupChainSortStore();
            const store = new DrawingStore();
            store.setStructure(normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } },
                    { name: 'Path', chain: { content: 'Edge', left: 'source', right: 'target' } },
                    {
                        name: 'PathTriangle',
                        deps: { f: 'Path', g: 'Path', h: 'Path' },
                        equations: ['f.left = h.left', 'f.right = g.left', 'g.right = h.right']
                    }
                ]
            }));

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
            const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'v3' }, 'root');
            const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { label: 'e1' }, 'root');
            const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { label: 'e2' }, 'root');
            const loop = drawing.newArtefact('category.Edge', { source: v3, target: v3 }, { label: 'loop' }, 'root');
            const e3 = drawing.newArtefact('category.Edge', { source: v1, target: v3 }, { label: 'e3' }, 'root');

            const pathF = createChainPath([e1, e2], sortStore.getSort('category.Path')!.chain!);
            const pathG = createChainPath([loop], sortStore.getSort('category.Path')!.chain!);
            const pathH = createChainPath([e3], sortStore.getSort('category.Path')!.chain!);

            drawing.newArtefact('category.PathTriangle', { f: pathF, g: pathG, h: pathH }, { label: 'tri' }, 'root');
            store.addDrawing('Main', drawing, 'category');

            const exportedHrx = exportHrx(['Main'], sortStore, store);
            expect(exportedHrx).toContain('"chain"');
            expect(exportedHrx).toContain('"content": "Edge"');

            // Hydrate back in a clean store
            const newSorts = new SortStore();
            const newStore = new DrawingStore();
            loadHrxArchive(exportedHrx, newSorts, newStore);

            const reloaded = newStore.getDrawing('Main')?.drawing;
            expect(reloaded).toBeDefined();
            const reloadedTri = reloaded!.getArtefacts().find(a => a.data.label === 'tri');
            expect(reloadedTri).toBeDefined();
            expect(isChainPath(reloadedTri!.dependencies.f)).toBe(true);
            const reloadedF = reloadedTri!.dependencies.f as any;
            expect(reloadedF.elements.map((el: Artefact) => el.data.label)).toEqual(['e1', 'e2']);
        });
    });

    describe('rule matching with chain premises', () => {
        function buildChainRule(sortStore: SortStore): Drawing {
            const rule = new Drawing(sortStore);
            const rx = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'x' }, 'root');
            const ry = rule.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'y' }, 'root');
            // Chain premise p : Path from x to y
            rule.newArtefact('category.Path', { left: rx, right: ry }, { label: 'p' }, 'root');

            rule.addLayer('conclusion', 'Conclusion', 'root');
            // Conclusion creates a single direct Edge from x to y
            rule.newArtefact('category.Edge', { source: rx, target: ry }, { label: 'shortcut' }, 'conclusion');
            rule.setIsRule(true);
            return rule;
        }

        it('returns no applications when no content path connects the endpoints', () => {
            const sortStore = setupChainSortStore();
            const host = new Drawing(sortStore);
            host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');

            const rule = buildChainRule(sortStore);
            const apps = findFirstOrderRuleApplications(rule, host);
            expect(apps).toHaveLength(0);
        });

        it('matches a path of one edge', () => {
            const sortStore = setupChainSortStore();
            const host = new Drawing(sortStore);
            const a = host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            const b = host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
            const e = host.newArtefact('category.Edge', { source: a, target: b }, { label: 'e' }, 'root');

            const rule = buildChainRule(sortStore);
            const apps = findFirstOrderRuleApplications(rule, host);
            expect(apps).toHaveLength(1);
            const ruleP = rule.getArtefacts().find(art => art.sortName === 'category.Path')!;
            const bound = apps[0].matchedArtefacts.get(ruleP);
            expect(isChainPath(bound)).toBe(true);
            expect((bound as any).elements).toEqual([e]);

            const result = applyFirstOrderRule(rule, host, apps[0]);
            expect(result.artefacts).toHaveLength(1);
            expect(result.artefacts[0].sortName).toBe('category.Edge');
            expect(result.artefacts[0].dependencies.source).toBe(a);
            expect(result.artefacts[0].dependencies.target).toBe(b);
        });

        it('matches a multi-edge path and records chosen path on RuleApplication', () => {
            const sortStore = setupChainSortStore();
            const host = new Drawing(sortStore);
            const a = host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            const b = host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
            const c = host.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'c' }, 'root');
            const e1 = host.newArtefact('category.Edge', { source: a, target: b }, { label: 'e1' }, 'root');
            const e2 = host.newArtefact('category.Edge', { source: b, target: c }, { label: 'e2' }, 'root');

            const rule = buildChainRule(sortStore);
            const apps = findFirstOrderRuleApplications(rule, host);
            // Matches: a->b (via e1), b->c (via e2), and a->c (via [e1, e2])
            expect(apps).toHaveLength(3);
            const rx = rule.getArtefacts().find(art => art.data.label === 'x')!;
            const ry = rule.getArtefacts().find(art => art.data.label === 'y')!;
            const appAC = apps.find(app =>
                app.matchedArtefacts.get(rx) === a &&
                app.matchedArtefacts.get(ry) === c
            );
            expect(appAC).toBeDefined();
            const ruleP = rule.getArtefacts().find(art => art.sortName === 'category.Path')!;
            const bound = appAC!.matchedArtefacts.get(ruleP);
            expect(isChainPath(bound)).toBe(true);
            expect((bound as any).elements).toEqual([e1, e2]);
            expect(appAC!.matchedChains?.get(ruleP)).toBe(bound);
            // Must-involve includes elements of the path
            expect(appAC!.hostArtefacts.has(e1)).toBe(true);
            expect(appAC!.hostArtefacts.has(e2)).toBe(true);
        });

        it('enumerates multiple alternative paths between the endpoints', () => {
            const sortStore = setupChainSortStore();
            const host = new Drawing(sortStore);
            const a = host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            const b = host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
            const c = host.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'c' }, 'root');
            const d = host.newArtefact('category.Vertex', {}, { position: [300, 0], label: 'd' }, 'root');

            // Path 1: a -> b -> d
            host.newArtefact('category.Edge', { source: a, target: b }, { label: 'e1' }, 'root');
            host.newArtefact('category.Edge', { source: b, target: d }, { label: 'e2' }, 'root');
            // Path 2: a -> c -> d
            host.newArtefact('category.Edge', { source: a, target: c }, { label: 'e3' }, 'root');
            host.newArtefact('category.Edge', { source: c, target: d }, { label: 'e4' }, 'root');

            const rule = buildChainRule(sortStore);
            const apps = findFirstOrderRuleApplications(rule, host, { injective: false });
            expect(apps.length).toBeGreaterThanOrEqual(2);
        });
    });

    describe('Rocq export', () => {
        it('emits inductive path type with single-step and append constructors, and concatenation fixpoint', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
            drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { label: 'e1' }, 'root');

            const rocq = exportDrawingsToRocq([{ name: 'Main', drawing }], sortStore);
            expect(rocq).toContain('Inductive Path : Vertex -> Vertex -> Type :=');
            expect(rocq).toContain('| Path_step : forall (x y : Vertex), Edge x y -> Path x y');
            expect(rocq).toContain('| Path_cons : forall (x y z : Vertex), Edge x y -> Path y z -> Path x z.');
            expect(rocq).toContain('Fixpoint Path_concat {x y z : Vertex} (p1 : Path x y) : Path y z -> Path x z :=');
            expect(rocq).toContain('| Path_step e => fun p2 => Path_cons e p2');
            expect(rocq).toContain('| Path_cons e p1\' => fun p2 => Path_cons e (Path_concat p1\' p2)');
        });

        it.skipIf(!rocqAvailable)('generated Rocq export compiles with rocq', () => {
            const sortStore = setupChainSortStore();
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
            const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'v3' }, 'root');
            const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { label: 'e1' }, 'root');
            const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { label: 'e2' }, 'root');
            const loop = drawing.newArtefact('category.Edge', { source: v3, target: v3 }, { label: 'loop' }, 'root');
            const e3 = drawing.newArtefact('category.Edge', { source: v1, target: v3 }, { label: 'e3' }, 'root');

            const pathF = createChainPath([e1, e2], sortStore.getSort('category.Path')!.chain!);
            const pathG = createChainPath([loop], sortStore.getSort('category.Path')!.chain!);
            const pathH = createChainPath([e3], sortStore.getSort('category.Path')!.chain!);

            drawing.newArtefact('category.PathTriangle', { f: pathF, g: pathG, h: pathH }, { label: 'tri' }, 'root');

            const rocqCode = exportDrawingsToRocq([{ name: 'Main', drawing }], sortStore);

            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rocq-chain-'));
            const file = path.join(tmpDir, 'chain_test.v');
            fs.writeFileSync(file, rocqCode);
            const result = spawnSync('rocq', ['compile', file], { encoding: 'utf8', timeout: 60000 });
            fs.rmSync(tmpDir, { recursive: true, force: true });
            expect(result.status, `rocq compile failed:\n${result.stderr}\n---\n${rocqCode}`).toBe(0);
        });
    });

    describe('chain artefact drawing', () => {
        it('delegates drawing to content sort with endpoints mapped to leftDepKey and rightDepKey', () => {
            const sortStore = setupChainSortStore();
            const edgeDef = sortStore.getSort('category.Edge')!;
            const edgeDrawCalls: any[] = [];
            const mockElement = { attr: () => mockElement };
            edgeDef.drawFunction = (data, context) => {
                edgeDrawCalls.push({ data, context });
                return mockElement as any;
            };

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [10, 20] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 200] }, 'root');
            const p = drawing.newArtefact('category.Path', { left: v1, right: v2 }, {}, 'root');

            const mockContext = { append: () => mockContext, attr: () => mockContext, insert: () => mockContext } as any;
            p.draw(mockContext, undefined, undefined, sortStore.getSort('category.Path'), n => sortStore.getSort(n));

            expect(edgeDrawCalls).toHaveLength(1);
            expect(edgeDrawCalls[0].context).toBe(mockContext);
            expect(edgeDrawCalls[0].data.source.position).toEqual([10, 20]);
            expect(edgeDrawCalls[0].data.target.position).toEqual([100, 200]);
            expect(edgeDrawCalls[0].data.label).toBe('...');
            expect(p.svgElement).toBe(mockElement);
        });

        it('passes custom label when provided on chain artefact', () => {
            const sortStore = setupChainSortStore();
            const edgeDef = sortStore.getSort('category.Edge')!;
            const edgeDrawCalls: any[] = [];
            edgeDef.drawFunction = (data) => {
                edgeDrawCalls.push(data);
                return null;
            };

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [50, 50] }, 'root');
            const p = drawing.newArtefact('category.Path', { left: v1, right: v2 }, { label: 'myPath' }, 'root');

            p.draw({} as any, undefined, undefined, sortStore.getSort('category.Path'), n => sortStore.getSort(n));

            expect(edgeDrawCalls).toHaveLength(1);
            expect(edgeDrawCalls[0].label).toBe('myPath');
        });

        it('fills in content sort slider defaults when drawing', () => {
            const sortStore = new SortStore();
            const structure = normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    {
                        name: 'Vertex',
                        data: { position: 'position' },
                        deps: {}
                    },
                    {
                        name: 'Edge',
                        data: {
                            bend: { type: 'slider', min: -500, max: 500, default: 35 }
                        },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    },
                    {
                        name: 'Path',
                        chain: {
                            content: 'Edge',
                            left: 'source',
                            right: 'target'
                        }
                    }
                ]
            });
            materializeStructures([structure], sortStore);

            const edgeDef = sortStore.getSort('category.Edge')!;
            let receivedData: any = null;
            edgeDef.drawFunction = (data) => {
                receivedData = data;
                return null;
            };

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const p = drawing.newArtefact('category.Path', { left: v1, right: v2 }, {}, 'root');

            p.draw({} as any, undefined, undefined, sortStore.getSort('category.Path'), n => sortStore.getSort(n));

            expect(receivedData).not.toBeNull();
            expect(receivedData.bend).toBe(35);
        });

        it('returns null safely when left or right dependency data is missing', () => {
            const sortStore = setupChainSortStore();
            const pathDef = sortStore.getSort('category.Path')!;

            expect(pathDef.drawFunction({}, {} as any)).toBeNull();
            expect(pathDef.drawFunction({ left: { position: [0, 0] } }, {} as any)).toBeNull();
        });

        it('reports drawing implementation availability based on content sort', () => {
            const sortStore = setupChainSortStore();
            const pathDef = sortStore.getSort('category.Path')!;
            const edgeDef = sortStore.getSort('category.Edge')!;

            // Edge has no draw body yet
            expect(sortHasDrawingImplementation(pathDef, n => sortStore.getSort(n))).toBe(false);

            // Give Edge a draw body
            sortStore.setSortSource('category.Edge', { drawBody: 'return 1;', requires: [] });
            expect(sortHasDrawingImplementation(pathDef, n => sortStore.getSort(n))).toBe(true);
        });

        it('renders chain artefact via drawing.draw()', () => {
            const sortStore = setupChainSortStore();
            const edgeDef = sortStore.getSort('category.Edge')!;
            const mockElement = { attr: () => mockElement };
            edgeDef.drawFunction = () => mockElement as any;

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const p = drawing.newArtefact('category.Path', { left: v1, right: v2 }, {}, 'root');

            const fakeGroup = {
                attr: () => fakeGroup,
                classed: () => fakeGroup,
                selectAll: () => ({ attr: () => {} })
            };
            const fakeContext = {
                append: () => fakeGroup
            } as any;

            drawing.draw(fakeContext);
            expect(p.svgElement).toBe(mockElement);
        });
    });
});
