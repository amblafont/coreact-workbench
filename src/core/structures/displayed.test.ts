import { describe, expect, it } from 'vitest';
import {
    Drawing,
    DrawingStore,
    SortStore,
    applyFirstOrderRule,
    findFirstOrderRuleApplications,
    substructureRuleName
} from '../../index.svelte.ts';
import { registerDefaultSorts } from '../../test-support/defaultHrx';
import { buildComposableEdgesRule, makeDrawing, newSortStore } from '../../test-support/helpers.ts';

function setupDisplayed(sortStore: SortStore, drawingStore: DrawingStore): void {
    registerDefaultSorts(sortStore, drawingStore);
    const { rule } = buildComposableEdgesRule();
    rule.setIsAxiom(true);
    drawingStore.addDrawing('Comp', rule, 'category');

    drawingStore.setStructure({
        name: 'DisplayedCat',
        sorts: [
            { name: 'Vertex', copyOf: 'category.Vertex' }
        ],
        substructures: {
            B: { structure: 'category', remap: { Vertex: 'Vertex' } },
            A: { displayedOver: 'B' }
        }
    } as any, sortStore);
}

describe('displayed-over substructures', () => {
    it('materializes lifted sorts with projection dep and equations', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDisplayed(sortStore, drawingStore);

        const aVertex = sortStore.getSort('DisplayedCat.A.Vertex')!;
        expect(aVertex).toBeDefined();
        expect(aVertex.dependencies).toEqual({ B: 'DisplayedCat.Vertex' });
        expect(aVertex.equations.map(e => e.raw)).toEqual([]);

        const aEdge = sortStore.getSort('DisplayedCat.A.Edge')!;
        expect(aEdge).toBeDefined();
        expect(aEdge.dependencies).toEqual({
            source: 'DisplayedCat.A.Vertex',
            target: 'DisplayedCat.A.Vertex',
            B: 'DisplayedCat.B.Edge'
        });
        expect(aEdge.equations.map(e => e.raw)).toEqual([
            'B.source = source.B',
            'B.target = target.B'
        ]);

        const aTri = sortStore.getSort('DisplayedCat.A.Triangle')!;
        expect(aTri).toBeDefined();
        expect(aTri.dependencies['B']).toBe('DisplayedCat.B.Triangle');
        expect(aTri.dependencies['1']).toBe('DisplayedCat.A.Edge');
        expect(aTri.equations.map(e => e.raw)).toEqual([
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target',
            'B.1 = 1.B',
            'B.2 = 2.B',
            'B.o = o.B'
        ]);
    });

    it('imports and doubles first-order rules, but not non-rules', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        registerDefaultSorts(sortStore, drawingStore);
        const { rule } = buildComposableEdgesRule();
        rule.setIsAxiom(true);
        drawingStore.addDrawing('Comp', rule, 'category');

        // A plain (non-rule) drawing should not be imported as a displayed rule instance.
        const plain = makeDrawing();
        const v0 = plain.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = plain.newArtefact('category.Vertex', {}, { position: [1, 0], label: 'v1' }, 'root');
        plain.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e' }, 'root');
        drawingStore.addDrawing('JustAnEdge', plain, 'category');

        drawingStore.setStructure({
            name: 'DisplayedCat',
            sorts: [ { name: 'Vertex', copyOf: 'category.Vertex' } ],
            substructures: {
                B: { structure: 'category', remap: { Vertex: 'Vertex' } },
                A: { displayedOver: 'B' }
            }
        } as any, sortStore);

        const instances = drawingStore.getStructureRuleInstances('DisplayedCat', sortStore);
        const compName = substructureRuleName('DisplayedCat', 'A', 'Comp');
        expect(instances.has(compName)).toBe(true);
        expect(instances.has(substructureRuleName('DisplayedCat', 'A', 'JustAnEdge'))).toBe(false);

        const inst = instances.get(compName)!;
        const clone = drawingStore.instantiateRule(inst, sortStore)!;
        const arts = clone.getArtefacts();
        // Original Comp has 6 artefacts (3 vertices + 2 root edges + 1 conclusion edge); doubled => 12
        expect(arts.length).toBe(12);

        const baseEdges = arts.filter(a => a.sortName === 'DisplayedCat.B.Edge');
        const liftedEdges = arts.filter(a => a.sortName === 'DisplayedCat.A.Edge');
        expect(baseEdges.length).toBe(3);
        expect(liftedEdges.length).toBe(3);

        // each lifted edge depends on its base counterpart via B and on lifted vertices
        for (const e of liftedEdges) {
            const deps = e.dependencies as Record<string, any>;
            expect(deps.B).toBeDefined();
            expect(deps.B.sortName).toBe('DisplayedCat.B.Edge');
            expect(deps.source.id).toMatch(/__lifted$/);
            expect(deps.target.id).toMatch(/__lifted$/);
            expect(deps.B.dependencies.source.id).toMatch(/__base$/);
        }

        // lifted vertices depend on base vertices
        const liftedVertices = arts.filter(a => a.sortName === 'DisplayedCat.A.Vertex');
        expect(liftedVertices.length).toBe(3);
        for (const v of liftedVertices) {
            const deps = v.dependencies as Record<string, any>;
            expect(deps.B.id).toMatch(/__base$/);
        }
    });

    it('doubled displayed rule can be applied', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDisplayed(sortStore, drawingStore);

        const instanceName = substructureRuleName('DisplayedCat', 'A', 'Comp');
        const instance = drawingStore.getStructureRuleInstances('DisplayedCat', sortStore).get(instanceName)!;
        const rule = drawingStore.instantiateRule(instance, sortStore)!;

        // Host: a composable pair in A over a composable pair in B (shared displayed vertices).
        const host = new Drawing(sortStore);
        const bv0 = host.newArtefact('DisplayedCat.Vertex', {}, { position: [0, 0], label: 'bv0' }, 'root');
        const bv1 = host.newArtefact('DisplayedCat.Vertex', {}, { position: [1, 0], label: 'bv1' }, 'root');
        const bv2 = host.newArtefact('DisplayedCat.Vertex', {}, { position: [2, 0], label: 'bv2' }, 'root');
        const be1 = host.newArtefact('DisplayedCat.B.Edge', { source: bv0, target: bv1 }, { width: 2, bend: 0, label: 'be1' }, 'root');
        const be2 = host.newArtefact('DisplayedCat.B.Edge', { source: bv1, target: bv2 }, { width: 2, bend: 0, label: 'be2' }, 'root');
        const av0 = host.newArtefact('DisplayedCat.A.Vertex', { B: bv0 }, { position: [0, 1], label: 'av0' }, 'root');
        const av1 = host.newArtefact('DisplayedCat.A.Vertex', { B: bv1 }, { position: [1, 1], label: 'av1' }, 'root');
        const av2 = host.newArtefact('DisplayedCat.A.Vertex', { B: bv2 }, { position: [2, 1], label: 'av2' }, 'root');
        host.newArtefact('DisplayedCat.A.Edge', { source: av0, target: av1, B: be1 }, { width: 2, bend: 0, label: 'ae1' }, 'root');
        host.newArtefact('DisplayedCat.A.Edge', { source: av1, target: av2, B: be2 }, { width: 2, bend: 0, label: 'ae2' }, 'root');

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBeGreaterThan(0);
        const result = applyFirstOrderRule(rule, host, apps[0]);
        // Should add one composed base edge and one composed lifted edge.
        const created = result.artefacts;
        const aEdges = created.filter((a) => a.sortName === 'DisplayedCat.A.Edge');
        const bEdges = created.filter((a) => a.sortName === 'DisplayedCat.B.Edge');
        expect(aEdges.length).toBe(1);
        expect(bEdges.length).toBe(1);
        const newA = aEdges[0];
        const newB = bEdges[0];
        // Lifted composed edge projects to base composed edge.
        expect((newA.dependencies as any).B).toBe(newB);
        // And their endpoint deps are the lifted/base endpoints.
        expect((newA.dependencies as any).source).toBe(av0);
        expect((newA.dependencies as any).target).toBe(av2);
        expect((newB.dependencies as any).source).toBe(bv0);
        expect((newB.dependencies as any).target).toBe(bv2);
    });

    it('round-trips displayedOver through HRX and infers structure', async () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        setupDisplayed(sortStore, drawingStore);

        // Export/import via HRX
        const { exportHrx } = await import('../../hrx/export');
        const { loadHrxArchive } = await import('../../hrx/load');
        const archive = exportHrx([], sortStore, drawingStore);

        const importedSorts = new SortStore();
        const importedDrawings = new DrawingStore();
        loadHrxArchive(archive, importedSorts, importedDrawings);

        const def = importedDrawings.getStructure('DisplayedCat')!;
        expect(def.substructures?.A.displayedOver).toBe('B');
        expect(def.substructures?.A.structure).toBe('category'); // inferred/persisted
        expect(importedSorts.getSort('DisplayedCat.A.Edge')?.dependencies.B).toBe('DisplayedCat.B.Edge');
    });

    it('rejects invalid displayedOver declarations', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        registerDefaultSorts(sortStore, drawingStore);

        expect(() => drawingStore.setStructure({
            name: 'Bad',
            substructures: {
                A: { displayedOver: 'B' } as any
            }
        } as any, sortStore)).toThrow(/missing sibling/);

        expect(() => drawingStore.setStructure({
            name: 'Bad2',
            sorts: [{ name: 'Vertex', copyOf: 'category.Vertex' }],
            substructures: {
                B: { structure: 'category', remap: { Vertex: 'Vertex' } },
                A: { displayedOver: 'B', remap: { Vertex: 'Vertex' } } as any
            }
        } as any, sortStore)).toThrow(/cannot declare 'remap'/);
    });

    it('allows own sorts to depend on displayed substructure sorts', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        registerDefaultSorts(sortStore, drawingStore);

        drawingStore.setStructure({
            name: 'DisplayedCat',
            sorts: [
                { name: 'Vertex', copyOf: 'category.Vertex' },
                { name: 'MarkedEdge', deps: { e: 'A.Edge' } }
            ],
            substructures: {
                B: { structure: 'category', remap: { Vertex: 'Vertex' } },
                A: { displayedOver: 'B' }
            }
        } as any, sortStore);

        const marked = sortStore.getSort('DisplayedCat.MarkedEdge')!;
        expect(marked).toBeDefined();
        expect(marked.dependencies).toEqual({ e: 'DisplayedCat.A.Edge' });

        // Displayed semantics unchanged.
        const aEdge = sortStore.getSort('DisplayedCat.A.Edge')!;
        expect(aEdge.dependencies).toEqual({
            source: 'DisplayedCat.A.Vertex',
            target: 'DisplayedCat.A.Vertex',
            B: 'DisplayedCat.B.Edge'
        });
        expect(aEdge.equations.map(e => e.raw)).toEqual([
            'B.source = source.B',
            'B.target = target.B'
        ]);
    });

    it('allows own sorts to depend on normal substructure sorts', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        registerDefaultSorts(sortStore, drawingStore);

        drawingStore.setStructure({
            name: 'S',
            sorts: [
                { name: 'Vertex', copyOf: 'category.Vertex' },
                { name: 'MarkedEdge', deps: { e: 'sub.Edge' } }
            ],
            substructures: {
                sub: { structure: 'category', remap: { Vertex: 'Vertex' } }
            }
        } as any, sortStore);

        const marked = sortStore.getSort('S.MarkedEdge')!;
        expect(marked).toBeDefined();
        expect(marked.dependencies).toEqual({ e: 'S.sub.Edge' });
    });

    it('reports cycles involving own and substructure sort dependencies clearly', () => {
        const sortStore = newSortStore();
        const drawingStore = new DrawingStore();
        registerDefaultSorts(sortStore, drawingStore);

        // A normal substructure sort has a dependency on own sort A; A itself
        // depends on a displayed sort whose base is that substructure sort,
        // closing the cycle across own/substructure sorts.
        expect(() => drawingStore.setStructure({
            name: 'BadCycle',
            sorts: [
                { name: 'A', deps: { e: 'Displayed.Edge' } }
            ],
            substructures: {
                B: { structure: 'category', remap: { Vertex: 'A', Edge: 'A' } },
                Displayed: { displayedOver: 'B' }
            }
        } as any, sortStore)).toThrow(/Consistency Check Failed|Cyclic|unresolved sort dependencies/);
    });
});
