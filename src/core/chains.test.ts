import { describe, it, expect } from 'vitest';
import {
    Drawing,
    DrawingStore,
    SortStore,
    findFirstOrderRuleApplications,
    applyFirstOrderRule,
    filterNoProgressRuleApplications,
    filterRedundantRuleApplications,
    type Artefact
} from '../index.svelte.ts';
import { normalizeStructureDefinition, materializeStructures } from './structures';
import { isChainPath, createChainPath, chainPathSummary } from './chainPaths';
import { sortHasDrawingImplementation } from './sorts';
import { exportDrawingsToRocq } from '../rocq_export';
import { exportHrx } from '../hrx/export';
import { loadHrxArchive } from '../hrx/load';
import { parseHrx } from '../hrx/codec';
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

function setupAttributedChainSortStore(bendDefault = 0): SortStore {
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
                    width: 'number',
                    bend: { type: 'slider', min: -500, max: 500, default: bendDefault }
                },
                deps: { source: 'Vertex', target: 'Vertex' }
            },
            {
                name: 'Path',
                chain: { content: 'Edge', left: 'source', right: 'target' }
            }
        ]
    });
    materializeStructures([structure], sortStore);
    return sortStore;
}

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

        it('gives a materialized chain sort the same data attributes as its content sort', () => {
            const sortStore = setupAttributedChainSortStore(12);
            const edgeDef = sortStore.getSort('category.Edge')!;
            const pathDef = sortStore.getSort('category.Path')!;

            expect(pathDef.attributes).toEqual(edgeDef.attributes);
            expect(pathDef.attributes).toEqual({
                width: 'number',
                bend: { type: 'slider', min: -500, max: 500, default: 12 }
            });
            expect(pathDef.attributes.bend).not.toBe(edgeDef.attributes.bend);
        });

        it('derives attributes even when newSort is called directly with empty attributes', () => {
            const sortStore = new SortStore();
            sortStore.newSort('Vertex', {}, { position: 'position' }, () => null);
            sortStore.newSort('Edge', { source: 'Vertex', target: 'Vertex' }, { width: 'number' }, () => null);
            sortStore.newSort(
                'Path',
                { left: 'Vertex', right: 'Vertex' },
                {},
                () => null,
                undefined,
                [],
                { contentSortName: 'Edge', leftDepKey: 'source', rightDepKey: 'target' }
            );

            expect(sortStore.getSort('Path')!.attributes).toEqual({ width: 'number' });
        });

        it('derives attributes for copyOf and substructure-remapped chain sorts from the resolved content sort', () => {
            const sortStore = new SortStore();
            const base = normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -10, max: 10, default: 3 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    },
                    { name: 'Path', chain: { content: 'Edge', left: 'source', right: 'target' } }
                ]
            });
            const copy = normalizeStructureDefinition({
                name: 'copycat',
                sorts: [
                    { name: 'Vertex', copyOf: 'category.Vertex' },
                    { name: 'Edge', copyOf: 'category.Edge' },
                    { name: 'Path', copyOf: 'category.Path' }
                ]
            });
            const wrapper = normalizeStructureDefinition({
                name: 'wrapper',
                substructures: { vertical: { structure: 'category' } }
            });

            materializeStructures([base, copy, wrapper], sortStore);

            expect(sortStore.getSort('copycat.Path')!.chain!.contentSortName).toBe('copycat.Edge');
            expect(sortStore.getSort('copycat.Path')!.attributes).toEqual(sortStore.getSort('copycat.Edge')!.attributes);
            expect(sortStore.getSort('wrapper.vertical.Path')!.chain!.contentSortName).toBe('wrapper.vertical.Edge');
            expect(sortStore.getSort('wrapper.vertical.Path')!.attributes)
                .toEqual(sortStore.getSort('wrapper.vertical.Edge')!.attributes);
        });

        it('remaps inherited relativePosition targets to the derived left and right dependencies', () => {
            const sortStore = new SortStore();
            const structure = normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: {
                            fromOffset: { type: 'relativePosition', target: 'source.position' },
                            toOffset: { type: 'relativePosition', target: 'target.position' }
                        },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    },
                    { name: 'Path', chain: { content: 'Edge', left: 'source', right: 'target' } }
                ]
            });
            materializeStructures([structure], sortStore);

            expect(sortStore.getSort('category.Path')!.attributes).toEqual({
                fromOffset: { type: 'relativePosition', target: 'left.position' },
                toOffset: { type: 'relativePosition', target: 'right.position' }
            });
        });

        it('rejects inherited relativePosition attributes targeting other content dependencies', () => {
            const sortStore = new SortStore();
            const structure = normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { offset: { type: 'relativePosition', target: 'middle.position' } },
                        deps: { source: 'Vertex', target: 'Vertex', middle: 'Vertex' }
                    },
                    { name: 'Path', chain: { content: 'Edge', left: 'source', right: 'target' } }
                ]
            });

            expect(() => materializeStructures([structure], sortStore))
                .toThrow(/cannot inherit relativePosition attribute 'offset' targeting content dependency 'middle'/);
        });

        it('refreshes chain attributes when content sort attributes are replaced', () => {
            const sortStore = setupAttributedChainSortStore();
            const edgeDef = sortStore.getSort('category.Edge')!;
            edgeDef.attributes = { width: 'string', extra: 'boolean' };

            sortStore.resyncChainAttributes();

            expect(sortStore.getSort('category.Path')!.attributes).toEqual({ width: 'string', extra: 'boolean' });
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

        it('requires inherited data fields and fills inherited slider defaults on chain artefacts', () => {
            const sortStore = setupAttributedChainSortStore(9);
            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');

            expect(() => drawing.newArtefact('category.Path', { left: v1, right: v2 }, { label: 'p' }, 'root'))
                .toThrow(/Missing data attribute 'width' for artefact of sort 'category.Path'/);

            const path = drawing.newArtefact('category.Path', { left: v1, right: v2 }, { width: 3 }, 'root');
            expect(path.data).toEqual({ width: 3, bend: 9, label: '...' });

            expect(() => drawing.newArtefact(
                'category.Path',
                { left: v1, right: v2 },
                { width: 3, unexpected: true },
                'root'
            )).toThrow(/Unexpected data attribute 'unexpected' provided for sort 'category.Path'/);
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

        it('round-trips chain sort attributes and chain artefact data without data-field conflicts', () => {
            const sortStore = setupAttributedChainSortStore(15);
            const store = new DrawingStore();
            store.setStructure(normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    {
                        name: 'Edge',
                        data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 15 } },
                        deps: { source: 'Vertex', target: 'Vertex' }
                    },
                    { name: 'Path', chain: { content: 'Edge', left: 'source', right: 'target' } }
                ]
            }));

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const pathArtefact = drawing.newArtefact(
                'category.Path',
                { left: v1, right: v2 },
                { width: 4, bend: -25, label: 'p' },
                'root'
            );
            expect(pathArtefact.data.width).toBe(4);
            store.addDrawing('Main', drawing, 'category');

            const exported = exportHrx(['Main'], sortStore, store);
            const sections = parseHrx(exported).sections;
            const structures = JSON.parse(sections.get('structures.json')!) as Array<{
                sorts?: Array<{ name: string; data?: unknown }>;
            }>;
            expect(structures[0].sorts!.find(sort => sort.name === 'Path')!.data).toBeUndefined();

            const freshSorts = new SortStore();
            const freshStore = new DrawingStore();
            expect(() => loadHrxArchive(exported, freshSorts, freshStore)).not.toThrow();

            expect(freshSorts.getSort('category.Path')!.attributes)
                .toEqual(freshSorts.getSort('category.Edge')!.attributes);
            const reloadedPath = freshStore.getDrawing('Main')!.drawing.getArtefacts()
                .find(a => a.sortName === 'category.Path')!;
            expect(reloadedPath.data).toEqual({ width: 4, bend: -25, label: 'p' });

            // Re-importing the same structure must not flag the chain's derived
            // data fields as a change.
            const reloadedStore = new DrawingStore();
            const reloadedSorts = new SortStore();
            loadHrxArchive(exported, reloadedSorts, reloadedStore);
            expect(() => loadHrxArchive(exported, reloadedSorts, reloadedStore)).not.toThrow();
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

        function setupCompChainSortStore(): SortStore {
            const sortStore = new SortStore();
            const structure = normalizeStructureDefinition({
                name: 'category',
                sorts: [
                    { name: 'Vertex', data: { position: 'position' }, deps: {} },
                    { name: 'Edge', deps: { source: 'Vertex', target: 'Vertex' } },
                    {
                        name: 'Path',
                        chain: {
                            content: 'Edge',
                            left: 'source',
                            right: 'target'
                        }
                    },
                    {
                        name: 'Comp',
                        deps: { source: 'Path', target: 'Edge' },
                        equations: ['target.source = source.left', 'target.target = source.right']
                    }
                ]
            });
            materializeStructures([structure], sortStore);
            return sortStore;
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

        it('includes internal content artefact dependencies in hostArtefacts for a matched chain path', () => {
            const sortStore = setupChainSortStore();
            const host = new Drawing(sortStore);
            const a = host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            const b = host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
            const c = host.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'c' }, 'root');
            const e1 = host.newArtefact('category.Edge', { source: a, target: b }, { label: 'e1' }, 'root');
            const e2 = host.newArtefact('category.Edge', { source: b, target: c }, { label: 'e2' }, 'root');

            const rule = buildChainRule(sortStore);
            const apps = findFirstOrderRuleApplications(rule, host);
            const rx = rule.getArtefacts().find(art => art.data.label === 'x')!;
            const ry = rule.getArtefacts().find(art => art.data.label === 'y')!;
            const appAC = apps.find(app =>
                app.matchedArtefacts.get(rx) === a &&
                app.matchedArtefacts.get(ry) === c
            );
            expect(appAC).toBeDefined();

            const ruleP = rule.getArtefacts().find(art => art.sortName === 'category.Path')!;
            const bound = appAC!.matchedArtefacts.get(ruleP)!;
            expect(isChainPath(bound)).toBe(true);
            expect((bound as any).elements).toEqual([e1, e2]);

            // Path elements are present.
            expect(appAC!.hostArtefacts.has(e1)).toBe(true);
            expect(appAC!.hostArtefacts.has(e2)).toBe(true);
            // Internal content artefact dependency (middle vertex) must also be present.
            expect(appAC!.hostArtefacts.has(b)).toBe(true);
            // Endpoints are also dependencies of the path.
            expect(appAC!.hostArtefacts.has(a)).toBe(true);
            expect(appAC!.hostArtefacts.has(c)).toBe(true);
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

        it('applies a conclusion that depends on a matched chain path wrapper', () => {
            const sortStore = setupCompChainSortStore();
            const rule = new Drawing(sortStore);
            const rx = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'x' }, 'root');
            const ry = rule.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'y' }, 'root');
            const p = rule.newArtefact('category.Path', { left: rx, right: ry }, { label: 'p' }, 'root');

            rule.addLayer('conclusion', 'Conclusion', 'root');
            const f = rule.newArtefact('category.Edge', { source: rx, target: ry }, { label: 'f' }, 'conclusion');
            const pathMeta = sortStore.getSort('category.Path')!.chain!;
            rule.newArtefact('category.Comp', {
                source: createChainPath([p], pathMeta),
                target: f
            }, { label: 'c' }, 'conclusion');
            rule.setIsRule(true);

            const host = new Drawing(sortStore);
            const a = host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            const b = host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
            const c = host.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'c' }, 'root');
            const e1 = host.newArtefact('category.Edge', { source: a, target: b }, { label: 'e1' }, 'root');
            const e2 = host.newArtefact('category.Edge', { source: b, target: c }, { label: 'e2' }, 'root');

            const apps = findFirstOrderRuleApplications(rule, host);
            const rxArt = rule.getArtefacts().find(art => art.data.label === 'x')!;
            const ryArt = rule.getArtefacts().find(art => art.data.label === 'y')!;
            const appAC = apps.find(app =>
                app.matchedArtefacts.get(rxArt) === a &&
                app.matchedArtefacts.get(ryArt) === c
            );
            expect(appAC).toBeDefined();

            const result = applyFirstOrderRule(rule, host, appAC!);
            const comp = result.artefacts.find(art => art.sortName === 'category.Comp');
            const edge = result.artefacts.find(art => art.sortName === 'category.Edge');
            expect(comp).toBeDefined();
            expect(edge).toBeDefined();
            expect(isChainPath(comp!.dependencies.source)).toBe(true);
            expect((comp!.dependencies.source as any).elements).toEqual([e1, e2]);
            expect(comp!.dependencies.target).toBe(edge);
            expect(edge!.dependencies.source).toBe(a);
            expect(edge!.dependencies.target).toBe(c);
        });

        it('filters no-progress and redundant Comp matches by chain-path source identity', () => {
            const sortStore = setupCompChainSortStore();
            // Rule: for a path p : a -> b, conclude Edge f : a -> b and Comp(source=p, target=f).
            const rule = new Drawing(sortStore);
            const ra = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
            const rb = rule.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
            const p = rule.newArtefact('category.Path', { left: ra, right: rb }, { label: 'p' }, 'root');
            rule.addLayer('conclusion', 'Conclusion', 'root');
            const fRule = rule.newArtefact('category.Edge', { source: ra, target: rb }, { label: 'f' }, 'conclusion');
            const pathMeta = sortStore.getSort('category.Path')!.chain!;
            rule.newArtefact('category.Comp', {
                source: createChainPath([p], pathMeta),
                target: fRule
            }, { label: 'comp' }, 'conclusion');
            rule.setIsRule(true);

            // Host (chaincat "test" shape): u:a1->a2, v:a2->a4, f:a1->a4, w:a4->a14,
            // and an existing Comp(source=[u,v], target=f).
            const host = new Drawing(sortStore);
            const a1 = host.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a1' }, 'root');
            const a2 = host.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'a2' }, 'root');
            const a4 = host.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'a4' }, 'root');
            const a14 = host.newArtefact('category.Vertex', {}, { position: [300, 0], label: 'a14' }, 'root');
            const u = host.newArtefact('category.Edge', { source: a1, target: a2 }, { label: 'u' }, 'root');
            const v = host.newArtefact('category.Edge', { source: a2, target: a4 }, { label: 'v' }, 'root');
            const f = host.newArtefact('category.Edge', { source: a1, target: a4 }, { label: 'f' }, 'root');
            const w = host.newArtefact('category.Edge', { source: a4, target: a14 }, { label: 'w' }, 'root');
            host.newArtefact('category.Comp', {
                source: createChainPath([u, v], pathMeta),
                target: f
            }, { label: 'existingComp' }, 'root');

            const apps = findFirstOrderRuleApplications(rule, host, { injective: false, flexible: true, mustInvolve: [] });
            const pathOf = (app: typeof apps[number]): Artefact[] => {
                const img = app.matchedArtefacts.get(p);
                expect(isChainPath(img)).toBe(true);
                return [...(img as any).elements] as Artefact[];
            };
            const hasPath = (list: typeof apps, elems: Artefact[]) =>
                list.some(app => {
                    const got = pathOf(app);
                    return got.length === elems.length && got.every((e, i) => e === elems[i]);
                });

            // Sanity: the reported matches are present.
            expect(hasPath(apps, [u, v])).toBe(true);
            expect(hasPath(apps, [f, w])).toBe(true);
            expect(hasPath(apps, [f])).toBe(true);
            expect(hasPath(apps, [u, v, w])).toBe(true);

            // No-progress: [u,v] is already witnessed by existing Comp; [f,w] is new.
            const noProgress = filterNoProgressRuleApplications(rule, host, apps);
            expect(hasPath(noProgress, [u, v])).toBe(false);
            expect(hasPath(noProgress, [f, w])).toBe(true);
            expect(hasPath(noProgress, [f])).toBe(true);
            expect(hasPath(noProgress, [u, v, w])).toBe(true);

            // Redundant: distinct source paths must NOT collapse, even when endpoints agree.
            const redundant = filterRedundantRuleApplications(rule, host, apps);
            expect(hasPath(redundant, [u, v])).toBe(true);
            expect(hasPath(redundant, [f])).toBe(true);      // must not be collapsed with [u,v]
            expect(hasPath(redundant, [u, v, w])).toBe(true);
            expect(hasPath(redundant, [f, w])).toBe(true);   // must not be collapsed with [u,v,w]

            // Guard: applying a chain-path match still succeeds (apply resolves chain deps).
            const fwApp = apps.find(app => {
                const got = pathOf(app);
                return got.length === 2 && got[0] === f && got[1] === w;
            })!;
            expect(fwApp).toBeDefined();
            const result = applyFirstOrderRule(rule, host, fwApp);
            const newComp = result.artefacts.find(art => art.sortName === 'category.Comp');
            expect(newComp).toBeDefined();
            expect(isChainPath(newComp!.dependencies.source)).toBe(true);
            expect((newComp!.dependencies.source as any).elements).toEqual([f, w]);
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

        it('forwards inherited data fields to the content draw function', () => {
            const sortStore = setupAttributedChainSortStore(11);
            const edgeDef = sortStore.getSort('category.Edge')!;
            let receivedData: any = null;
            edgeDef.drawFunction = (data) => {
                receivedData = data;
                return null;
            };

            const drawing = new Drawing(sortStore);
            const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
            const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
            const path = drawing.newArtefact(
                'category.Path',
                { left: v1, right: v2 },
                { width: 7, label: 'wide' },
                'root'
            );

            path.draw({} as any, undefined, undefined, sortStore.getSort('category.Path'), n => sortStore.getSort(n));

            expect(receivedData.width).toBe(7);
            expect(receivedData.bend).toBe(11);
            expect(receivedData.label).toBe('wide');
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
