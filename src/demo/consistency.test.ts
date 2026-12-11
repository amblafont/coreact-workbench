import { describe, it, expect } from 'vitest';
import { EqualityArtefact } from '../index.svelte.ts';
import { makeDrawing, makeVertex, makeEdge } from '../test-support/helpers';

describe('consistency checks', () => {
    it('rejects an invalid position attribute', () => {
        const drawing = makeDrawing();
        expect(() =>
            drawing.newArtefact('category.Vertex', {}, { position: '200, 300', label: 'InvalidPos' })
        ).toThrowError(/Consistency Check Failed/);
    });

    it('rejects a missing dependency', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        expect(() =>
            drawing.newArtefact('category.Edge', { source: v0 }, { width: 4, bend: 0 })
        ).toThrowError(/Consistency Check Failed/);
    });

    it('rejects a wrong dependency type', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e0 = makeEdge(drawing, 'e0', v0, v1);
        expect(() =>
            drawing.newArtefact('category.Edge', { source: v0, target: e0 }, { width: 4, bend: 0 })
        ).toThrowError(/Consistency Check Failed/);
    });

    it('rejects an unexpected dependency', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        expect(() =>
            drawing.newArtefact('category.Edge', { source: v0, target: v1, unexpected: v0 }, { width: 4, bend: 0 })
        ).toThrowError(/Consistency Check Failed/);
    });

    it('rejects a dependency on an artefact not in a lower ancestor layer', () => {
        const drawing = makeDrawing();
        drawing.addLayer('layer-1', 'Child Layer 1', 'root');
        const v0 = makeVertex(drawing, 'v0');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'v_top' }, 'layer-1');
        expect(() =>
            drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'invalid_edge' }, 'root')
        ).toThrowError(/Consistency Check Failed/);
    });
});

describe('Drawing.setArtefactLayer automatic relocation', () => {
    it('moves dependencies along when moving an artefact to an ancestor layer', () => {
        const drawing = makeDrawing();
        drawing.addLayer('sub', 'Sub', 'root');
        drawing.addLayer('deep', 'Deep', 'sub');
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'deep');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'v1' }, 'deep');
        const edge = makeEdge(drawing, 'e', v0, v1, 'deep');

        const moved = drawing.setArtefactLayer(edge, 'sub');

        expect(moved).toEqual([v0, v1]);
        expect(edge.layerId).toBe('sub');
        expect(v0.layerId).toBe('sub');
        expect(v1.layerId).toBe('sub');
    });

    it('moves dependents along when moving an artefact to a descendant layer', () => {
        const drawing = makeDrawing();
        drawing.addLayer('child', 'Child', 'root');
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const edge = makeEdge(drawing, 'e', v0, v1);

        const moved = drawing.setArtefactLayer(v0, 'child');

        expect(moved).toEqual([edge]);
        expect(v0.layerId).toBe('child');
        expect(edge.layerId).toBe('child');
        expect(v1.layerId).toBe('root');
    });

    it('moves both dependencies and dependents across branches and leaves unrelated artefacts alone', () => {
        const drawing = makeDrawing();
        drawing.addLayer('p', 'P', 'root');
        drawing.addLayer('q', 'Q', 'root');
        const unrelated = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'unrelated' }, 'q');
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'q');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'v1' }, 'q');
        const edge = makeEdge(drawing, 'e', v0, v1, 'q');
        const mono = drawing.newArtefact('category.isMono', { arrow: edge }, { label: 'mono' }, 'q');

        const moved = drawing.setArtefactLayer(edge, 'p');

        expect(moved).toEqual([v0, v1, mono]);
        expect(edge.layerId).toBe('p');
        expect(v0.layerId).toBe('p');
        expect(v1.layerId).toBe('p');
        expect(mono.layerId).toBe('p');
        expect(unrelated.layerId).toBe('q');
    });

    it('returns an empty list when the move is already consistent', () => {
        const drawing = makeDrawing();
        drawing.addLayer('child', 'Child', 'root');
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const edge = makeEdge(drawing, 'e', v0, v1, 'child');

        const moved = drawing.setArtefactLayer(edge, 'root');

        expect(moved).toEqual([]);
        expect(edge.layerId).toBe('root');
        expect(v0.layerId).toBe('root');
        expect(v1.layerId).toBe('root');
    });

    it('relocates the children of a moved equality artefact', () => {
        const drawing = makeDrawing();
        drawing.addLayer('sub', 'Sub', 'root');
        drawing.addLayer('deep', 'Deep', 'sub');
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'deep');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'v1' }, 'deep');
        const equality = drawing.newEqualityArtefact([v0, v1], 'deep');

        const moved = drawing.setArtefactLayer(equality, 'sub');

        expect(moved).toEqual([v0, v1]);
        expect(equality.layerId).toBe('sub');
        expect(equality.children).toEqual([v0, v1]);
    });

    it('still rejects an unknown target layer', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');

        expect(() => drawing.setArtefactLayer(v0, 'missing')).toThrowError(/Layer 'missing' does not exist/);
    });
});

describe('Drawing.getBestLayerForDependencies', () => {
    it('returns null for no dependencies', () => {
        const drawing = makeDrawing();
        expect(drawing.getBestLayerForDependencies([])).toBeNull();
    });

    it('returns the dependency layer when there is a single dependency', () => {
        const drawing = makeDrawing();
        drawing.addLayer('child', 'Child', 'root');
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'child');
        expect(drawing.getBestLayerForDependencies([v0.layerId])).toBe('child');
    });

    it('returns the deepest layer when all deps live there or in an ancestor', () => {
        const drawing = makeDrawing();
        drawing.addLayer('mid', 'Mid', 'root');
        drawing.addLayer('deep', 'Deep', 'mid');
        const vRoot = makeVertex(drawing, 'vRoot');
        const vMid = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'vMid' }, 'mid');
        const vDeep = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'vDeep' }, 'deep');
        expect(drawing.getBestLayerForDependencies([vRoot.layerId, vMid.layerId, vDeep.layerId])).toBe('deep');
    });

    it('returns null when a dep is not in the deepest layer or its ancestors', () => {
        const drawing = makeDrawing();
        drawing.addLayer('root2', 'Root 2', null, '#e74c3c');
        drawing.addLayer('a', 'A', 'root');
        drawing.addLayer('b', 'B', 'root2');
        const va = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'va' }, 'a');
        const vb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'vb' }, 'b');
        expect(drawing.getBestLayerForDependencies([va.layerId, vb.layerId])).toBeNull();
    });
});

describe('equality artefacts', () => {
    it('creates an equality artefact and merges overlapping children on the same layer', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');

        const eq1 = drawing.newEqualityArtefact([v0, v1], 'root');
        expect(eq1).toBeInstanceOf(EqualityArtefact);
        expect(eq1.children).toHaveLength(2);

        const eq2 = drawing.newEqualityArtefact([v1, v2], 'root');
        expect(eq2).toBeInstanceOf(EqualityArtefact);
        expect(eq2.children).toHaveLength(3);
        expect(eq1.children).toHaveLength(3);
    });

    it('does not merge equalities created in different layers', () => {
        const drawing = makeDrawing();
        drawing.addLayer('layer-1', 'Child Layer 1', 'root');
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const sq_v0 = drawing.newArtefact('category.Vertex', {}, { position: [400, 400], label: 'A' }, 'root');

        const eqRoot = drawing.newEqualityArtefact([v0, v1], 'root');
        const eqLayer1 = drawing.newEqualityArtefact([v2, sq_v0], 'layer-1');

        expect(eqRoot.children).toHaveLength(2);
        expect(eqLayer1.children).toHaveLength(2);
        expect(eqRoot).not.toBe(eqLayer1);
    });

    it('rejects a degenerate equality (fewer than 2 distinct elements)', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        expect(() => drawing.newEqualityArtefact([v0], 'root')).toThrowError(/Consistency Check Failed/);
    });

    it('rejects an equality across different sorts', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const p1 = makeEdge(drawing, 'p1', v0, v1);
        expect(() => drawing.newEqualityArtefact([v0, p1], 'root')).toThrowError(/Consistency Check Failed/);
    });

    it('rejects an equality between artefacts with non-equal dependencies', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const e0 = makeEdge(drawing, 'e0', v0, v1);
        const e1 = makeEdge(drawing, 'e1', v1, v2);
        expect(() => drawing.newEqualityArtefact([e1, e0], 'root')).toThrowError(/Consistency Check Failed/);
    });

    it('merges unchecked equalities sharing a dependency on the same layer', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');

        const eqA = drawing.addEqualityArtefactUnchecked([v0, v1], 'root');
        const eqB = drawing.addEqualityArtefactUnchecked([v1, v2], 'root');

        const eqs = drawing.getArtefacts().filter(a => a.sortName === 'Equality') as EqualityArtefact[];
        expect(eqs).toHaveLength(1);
        expect(eqs[0]).toBe(eqB);
        expect(eqB.children).toEqual([v0, v1, v2]);
        expect(drawing.getArtefactById(eqA.id)).toBeUndefined();
    });

    it('transitively merges a chain of unchecked equalities sharing children', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const v3 = makeVertex(drawing, 'v3');

        drawing.addEqualityArtefactUnchecked([v0, v1], 'root');
        drawing.addEqualityArtefactUnchecked([v1, v2], 'root');
        drawing.addEqualityArtefactUnchecked([v2, v3], 'root');

        const eqs = drawing.getArtefacts().filter(a => a.sortName === 'Equality') as EqualityArtefact[];
        expect(eqs).toHaveLength(1);
        expect(eqs[0].children).toEqual([v0, v1, v2, v3]);
    });

    it('does not merge unchecked equalities across different layers', () => {
        const drawing = makeDrawing();
        drawing.addLayer('layer-1', 'Child Layer 1', 'root');
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');

        drawing.addEqualityArtefactUnchecked([v0, v1], 'root');
        drawing.addEqualityArtefactUnchecked([v1, v2], 'layer-1');

        const eqs = drawing.getArtefacts().filter(a => a.sortName === 'Equality') as EqualityArtefact[];
        expect(eqs).toHaveLength(2);
    });

    it('removing a child updates the already-merged equality', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const v3 = makeVertex(drawing, 'v3');

        const eqA = drawing.addEqualityArtefactUnchecked([v0, v1, v2], 'root');
        const eqB = drawing.addEqualityArtefactUnchecked([v0, v3], 'root');
        expect(eqB).not.toBe(eqA);

        drawing.removeEqualityChild(eqB, v1);

        const eqs = drawing.getArtefacts().filter(a => a.sortName === 'Equality') as EqualityArtefact[];
        expect(eqs).toHaveLength(1);
        expect(eqs[0].children).toEqual([v0, v2, v3]);
    });

    it('merges equalities that start sharing a dependency after an artefact merge', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const v3 = makeVertex(drawing, 'v3');

        drawing.addEqualityArtefactUnchecked([v0, v1], 'root');
        drawing.addEqualityArtefactUnchecked([v2, v3], 'root');
        expect(drawing.getArtefacts().filter(a => a.sortName === 'Equality')).toHaveLength(2);

        const merged = drawing.mergeArtefacts(v1, v3);

        const eqs = drawing.getArtefacts().filter(a => a.sortName === 'Equality') as EqualityArtefact[];
        expect(eqs).toHaveLength(1);
        expect(eqs[0].children).toHaveLength(3);
        expect(eqs[0].children).toEqual(expect.arrayContaining([v0, v2, merged]));
        expect(eqs[0].children).not.toContain(v1);
    });
});

describe('artefact merge', () => {
    it('merges two vertices and updates dependent artefacts', () => {
        const drawing = makeDrawing();
        drawing.addLayer('layer-1', 'Child Layer 1', 'root');
        const tv0 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'tv0' }, 'root');
        const tv1 = drawing.newArtefact('category.Vertex', {}, { position: [200, 200], label: 'tv1' }, 'root');
        const sq_v1 = drawing.newArtefact('category.Vertex', {}, { position: [600, 400], label: 'B' }, 'root');
        const te0 = drawing.newArtefact('category.Edge', { source: tv0, target: sq_v1 }, { width: 2, bend: 0, label: 'te0' }, 'layer-1');

        expect(drawing.areDependenciesEqual(tv0, tv1)).toBe(true);

        const merged = drawing.mergeArtefacts(tv0, tv1);
        expect(merged).toBe(tv1);
        expect(merged.data.label).toBe('tv0, tv1');
        expect(merged.data.position).toEqual([200, 200]);
        expect(te0.dependencies.source).toBe(merged);
        expect(drawing.getArtefacts()).not.toContain(tv0);
    });

    it('rejects merging artefacts of different sorts/dependencies', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const edge = makeEdge(drawing, 'e0', v0, v1);
        expect(() => drawing.mergeArtefacts(v0, edge)).toThrowError(/Consistency Check Failed/);
    });

    it('rejects merging an artefact with itself', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        expect(() => drawing.mergeArtefacts(v0, v0)).toThrowError(/Consistency Check Failed/);
    });
});

describe('artefact duplicate', () => {
    it('duplicates a vertex and adds an equality artefact relating them', () => {
        const drawing = makeDrawing();
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [100, 200], label: 'v0' }, 'root');

        const { artefact: v0Dup, equality } = drawing.duplicateArtefact(v0, {}, { position: [150, 250], label: 'v0_copy' }, 'root');

        expect(v0Dup).toBeDefined();
        expect(v0Dup.sortName).toBe('category.Vertex');
        expect(v0Dup.data.label).toBe('v0_copy');
        expect(v0Dup.data.position).toEqual([150, 250]);
        expect(v0Dup).not.toBe(v0);

        expect(equality).toBeDefined();
        expect(equality.sortName).toBe('Equality');
        expect(drawing.areEqual(v0, v0Dup, 'root')).toBe(true);
        expect(drawing.areProvablyEqual(v0, v0Dup)).toBe(true);
    });

    it('duplicates an edge with identical dependencies and relates them with equality', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const e0 = makeEdge(drawing, 'e0', v0, v1);

        const { artefact: e0Dup, equality } = drawing.duplicateArtefact(
            e0,
            { source: v0, target: v1 },
            { width: 3, bend: 0, label: 'e0_copy' },
            'root'
        );

        expect(e0Dup).toBeDefined();
        expect(e0Dup.sortName).toBe('category.Edge');
        expect(e0Dup.data.width).toBe(3);
        expect(e0Dup.dependencies.source).toBe(v0);
        expect(e0Dup.dependencies.target).toBe(v1);

        expect(equality).toBeDefined();
        expect(drawing.areEqual(e0, e0Dup, 'root')).toBe(true);
        expect(drawing.areProvablyEqual(e0, e0Dup)).toBe(true);
    });

    it('duplicates an edge with provably equal alternative dependencies', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v0Alt = makeVertex(drawing, 'v0Alt');
        const v1 = makeVertex(drawing, 'v1');

        // Relate v0 and v0Alt by equality
        drawing.newEqualityArtefact([v0, v0Alt], 'root');
        expect(drawing.areEqual(v0, v0Alt, 'root')).toBe(true);

        const e0 = makeEdge(drawing, 'e0', v0, v1);

        // Duplicate e0 using v0Alt instead of v0 as source
        const { artefact: e0Dup } = drawing.duplicateArtefact(
            e0,
            { source: v0Alt, target: v1 },
            { width: 2, bend: 0, label: 'e0_dup' },
            'root'
        );

        expect(e0Dup.dependencies.source).toBe(v0Alt);
        expect(drawing.areEqual(e0, e0Dup, 'root')).toBe(true);
    });

    it('rejects duplicating with dependencies that are not provably equal', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const v2 = makeVertex(drawing, 'v2');
        const e0 = makeEdge(drawing, 'e0', v0, v1);

        expect(() => {
            drawing.duplicateArtefact(
                e0,
                { source: v2, target: v1 },
                { width: 2, bend: 0, label: 'bad_dup' },
                'root'
            );
        }).toThrowError(/Consistency Check Failed: Dependency 'source' for duplicate of 'e0' must be provably equal/);
    });

    it('rejects duplicating an equality artefact', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        const eq = drawing.newEqualityArtefact([v0, v1], 'root');

        expect(() => {
            drawing.duplicateArtefact(eq, {}, {}, 'root');
        }).toThrowError(/Consistency Check Failed: Cannot duplicate an equality artefact/);
    });

    it('rejects duplicating an artefact that is not in the drawing', () => {
        const drawing1 = makeDrawing();
        const drawing2 = makeDrawing();
        const v = makeVertex(drawing1, 'v');

        expect(() => {
            drawing2.duplicateArtefact(v, {}, { position: [0, 0] }, 'root');
        }).toThrowError(/Consistency Check Failed: Cannot duplicate an artefact that does not exist/);
    });

    it('can duplicate an artefact together with selected dependants, remapping dependencies', () => {
        const drawing = makeDrawing();

        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [50, 100], label: 'v3' }, 'root');
        const e = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e' }, 'root');
        const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { width: 2, bend: 0, label: 'e2' }, 'root');
        const e3 = drawing.newArtefact('category.Edge', { source: v1, target: v3 }, { width: 2, bend: 0, label: 'e3' }, 'root');
        const mono = drawing.newArtefact('category.isMono', { arrow: e }, { label: 'mono' }, 'root');
        const tri = drawing.newArtefact('category.Triangle', { '1': e, '2': e2, 'o': e3 }, { bend: 0, label: 'tri' }, 'root');

        const deps = drawing.getDirectDependants(e);
        expect(deps.map(d => d.artefact.sortName).sort()).toEqual(['category.Triangle', 'category.isMono']);

        const result = drawing.duplicateArtefacts(e, { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e_copy' }, 'root', [mono, tri]);
        expect(result.created).toHaveLength(3);

        const eCopy = result.created[0].artefact;
        const monoCopy = result.created.find(r => r.original === mono)!.artefact;
        const triCopy = result.created.find(r => r.original === tri)!.artefact;

        expect(monoCopy.sortName).toBe('category.isMono');
        expect(monoCopy.dependencies.arrow).toBe(eCopy);
        expect(triCopy.sortName).toBe('category.Triangle');
        expect(triCopy.dependencies['1']).toBe(eCopy);
        expect(triCopy.dependencies['2']).toBe(e2);
        expect(triCopy.dependencies['o']).toBe(e3);

        // Original dependants still point at original edge.
        expect(mono.dependencies.arrow).toBe(e);
        expect(tri.dependencies['1']).toBe(e);

        // Equalities were created for each duplicated artefact.
        expect(drawing.areProvablyEqual(e, eCopy)).toBe(true);
        expect(drawing.areProvablyEqual(mono, monoCopy)).toBe(true);
        expect(drawing.areProvablyEqual(tri, triCopy)).toBe(true);
    });

    it('does not duplicate unselected dependants', () => {
        const drawing = makeDrawing();

        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0] }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0] }, 'root');
        const e = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, bend: 0 }, 'root');
        drawing.newArtefact('category.isMono', { arrow: e }, {}, 'root');

        const before = drawing.getArtefacts().length;
        const result = drawing.duplicateArtefacts(e, { source: v1, target: v2 }, { width: 2, bend: 0, label: 'e2' }, 'root', []);
        expect(result.created).toHaveLength(1);
        // only edge copy + equality added
        expect(drawing.getArtefacts().length).toBe(before + 2);
    });
});

describe('layer provability', () => {
    it('is provable without isMono artefacts and non-provable when an isMono artefact is established in the layer', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const pv0 = makeVertex(drawing, 'pv0');
        const pv1 = makeVertex(drawing, 'pv1');
        const pre = makeEdge(drawing, 'pre', pv0, pv1);
        const pce = drawing.newArtefact('category.Edge', { source: pv0, target: pv1 }, { width: 2, bend: 0, label: 'pce' }, 'prov-child');

        drawing.addEqualityArtefactUnchecked([pre, pce], 'root');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);

        drawing.newArtefact('category.isMono', { arrow: pre }, {}, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(false);
    });

    it('is provable if an isMono artefact is established in the layer and in an ancestor layer', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const pv0 = makeVertex(drawing, 'pv0');
        const pv1 = makeVertex(drawing, 'pv1');
        const pre = makeEdge(drawing, 'pre', pv0, pv1);
        const pce = drawing.newArtefact('category.Edge', { source: pv0, target: pv1 }, { width: 2, bend: 0, label: 'pce' }, 'prov-child');

        drawing.addEqualityArtefactUnchecked([pre, pce], 'root');

        // isMono established in root AND prov-child
        drawing.newArtefact('category.isMono', { arrow: pre }, {}, 'root');
        drawing.newArtefact('category.isMono', { arrow: pre }, {}, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('is provable when the parent layer has an artefact with the same dependencies', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const pv0 = makeVertex(drawing, 'pv0');
        const pv1 = makeVertex(drawing, 'pv1');
        makeEdge(drawing, 'pre', pv0, pv1);
        drawing.newArtefact('category.Edge', { source: pv0, target: pv1 }, { width: 2, bend: 0, label: 'pce' }, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('is not provable when the parent layer has no artefact with the same dependencies', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const pv0 = makeVertex(drawing, 'pv0');
        const pv1 = makeVertex(drawing, 'pv1');
        const pv2 = makeVertex(drawing, 'pv2');
        makeEdge(drawing, 'pre', pv0, pv1);
        makeEdge(drawing, 'pce', pv0, pv2, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(false);
    });

    it('is provable when dependencies are provably equal to those of a parent artefact', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const pv0 = makeVertex(drawing, 'pv0');
        const pv1 = makeVertex(drawing, 'pv1');
        const pw0 = makeVertex(drawing, 'pw0');
        const pw1 = makeVertex(drawing, 'pw1');
        makeEdge(drawing, 'pre', pw0, pw1);
        makeEdge(drawing, 'pce', pv0, pv1, 'prov-child');
        drawing.newEqualityArtefact([pv0, pw0], 'root');
        drawing.newEqualityArtefact([pv1, pw1], 'root');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('is provable when child vertices and edge match parent vertices and edge structurally', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const rx = makeVertex(drawing, 'rx');
        const ry = makeVertex(drawing, 'ry');
        makeEdge(drawing, 'rf', rx, ry);
        const ca = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'ca' }, 'prov-child');
        const cb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cb' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: ca, target: cb }, { width: 2, bend: 0, label: 'ce' }, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('is not provable when the child edge is reversed', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const a = makeVertex(drawing, 'a');
        const b = makeVertex(drawing, 'b');
        makeEdge(drawing, 'f', a, b);
        drawing.newArtefact('category.Edge', { source: b, target: a }, { width: 2, bend: 0, label: 'g' }, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(false);
    });

    it('is provable with non-injective matching when only one parent vertex is available', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const x = makeVertex(drawing, 'x');
        makeEdge(drawing, 'loop', x, x);
        const ca = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'ca' }, 'prov-child');
        const cb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cb' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: ca, target: cb }, { width: 2, bend: 0, label: 'ce' }, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('is provable when a child equality premise is discharged by a parent equality', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const rx = makeVertex(drawing, 'rx');
        const ry = makeVertex(drawing, 'ry');
        makeEdge(drawing, 'rf', rx, ry);
        const ca = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'ca' }, 'prov-child');
        const cb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cb' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: ca, target: cb }, { width: 2, bend: 0, label: 'ce' }, 'prov-child');
        drawing.addEqualityArtefactUnchecked([ca, cb], 'prov-child');
        drawing.addEqualityArtefactUnchecked([rx, ry], 'root');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('is not provable when a child equality premise is not discharged by the parent', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const rx = makeVertex(drawing, 'rx');
        const ry = makeVertex(drawing, 'ry');
        makeEdge(drawing, 'rf', rx, ry);
        const ca = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'ca' }, 'prov-child');
        const cb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cb' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: ca, target: cb }, { width: 2, bend: 0, label: 'ce' }, 'prov-child');
        drawing.addEqualityArtefactUnchecked([ca, cb], 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(false);
    });

    it('matches two child edges sharing a vertex against a parent sharing that vertex', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const rx = makeVertex(drawing, 'rx');
        const ry = makeVertex(drawing, 'ry');
        const rz = makeVertex(drawing, 'rz');
        makeEdge(drawing, 'r1', rx, ry);
        makeEdge(drawing, 'r2', ry, rz);
        const ca = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'ca' }, 'prov-child');
        const cb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cb' }, 'prov-child');
        const cc = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cc' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: ca, target: cb }, { width: 2, bend: 0, label: 'c1' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: cb, target: cc }, { width: 2, bend: 0, label: 'c2' }, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(true);
    });

    it('does not match two child edges sharing a vertex against a parent that does not share it', () => {
        const drawing = makeDrawing();
        drawing.addLayer('prov-child', 'Prov Child', 'root');
        const rx = makeVertex(drawing, 'rx');
        const ry = makeVertex(drawing, 'ry');
        const rz = makeVertex(drawing, 'rz');
        const rw = makeVertex(drawing, 'rw');
        makeEdge(drawing, 'r1', rx, ry);
        makeEdge(drawing, 'r2', rz, rw);
        const ca = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'ca' }, 'prov-child');
        const cb = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cb' }, 'prov-child');
        const cc = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cc' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: ca, target: cb }, { width: 2, bend: 0, label: 'c1' }, 'prov-child');
        drawing.newArtefact('category.Edge', { source: cb, target: cc }, { width: 2, bend: 0, label: 'c2' }, 'prov-child');

        expect(drawing.checkLayerProvable('prov-child').provable).toBe(false);
    });
});

describe('Drawing.duplicateLayerSubtree', () => {
    it('copies a single layer as a sibling and preserves its presentation', () => {
        const drawing = makeDrawing();
        drawing.addLayer('mid', 'Mid', 'root', '#ff0000', true, false);
        drawing.newArtefact('category.Vertex', {}, { position: [1, 2], label: 'v0' }, 'mid');

        const copy = drawing.duplicateLayerSubtree('mid', 'Mid copy');

        expect(copy.id).not.toBe('mid');
        expect(copy.parentId).toBe('root');
        expect(copy.name).toBe('Mid copy');
        expect(copy.color).toBe('#ff0000');
        expect(copy.colorEnabled).toBe(true);
        expect(copy.visible).toBe(false);

        expect(drawing.getLayer('mid')?.name).toBe('Mid');
        expect(drawing.getAllLayers().map(l => l.id)).toEqual(['root', 'mid', copy.id]);
    });

    it('copies descendants and remaps dependencies inside the subtree to the copies', () => {
        const drawing = makeDrawing();
        drawing.addLayer('mid', 'Mid', 'root');
        drawing.addLayer('leaf', 'Leaf', 'mid');
        const a = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'leaf');
        const b = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'b' }, 'leaf');
        const edge = makeEdge(drawing, 'e', a, b, 'leaf');

        const copy = drawing.duplicateLayerSubtree('mid');

        const copyLeaf = drawing.getAllLayers().find(l => l.name === 'Leaf (copy)')!;
        expect(copyLeaf).toBeDefined();
        expect(copyLeaf.parentId).toBe(copy.id);

        const copyEdge = drawing.getArtefacts().find(x => x.layerId === copyLeaf.id && x.sortName === 'category.Edge')!;
        expect(copyEdge).not.toBe(edge);
        expect(copyEdge.layerId).toBe(copyLeaf.id);
        expect(copyEdge.dependencies.source.layerId).toBe(copyLeaf.id);
        expect(copyEdge.dependencies.target.layerId).toBe(copyLeaf.id);
        expect(copyEdge.dependencies.source).not.toBe(a);
        expect(copyEdge.dependencies.target).not.toBe(b);

        expect(edge.dependencies.source).toBe(a);
        expect(edge.dependencies.target).toBe(b);
    });

    it('keeps dependencies reaching outside the subtree pointing at the original', () => {
        const drawing = makeDrawing();
        drawing.addLayer('mid', 'Mid', 'root');
        const outside = makeVertex(drawing, 'outside');
        const inside = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'inside' }, 'mid');
        const cross = drawing.newArtefact(
            'category.Edge',
            { source: outside, target: inside },
            { width: 2, bend: 0, label: 'cross' },
            'mid'
        );

        const copy = drawing.duplicateLayerSubtree('mid');

        const copyCross = drawing.getArtefacts().find(x => x.layerId === copy.id && x.sortName === 'category.Edge')!;
        expect(copyCross.dependencies.source).toBe(outside);
        expect(copyCross.dependencies.target).not.toBe(inside);
        expect(cross.dependencies.target).toBe(inside);
    });

    it('copies equality artefacts with their children remapped to the copies', () => {
        const drawing = makeDrawing();
        drawing.addLayer('mid', 'Mid', 'root');
        const a = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'mid');
        const b = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'b' }, 'mid');
        const eq = drawing.addEqualityArtefactUnchecked([a, b], 'mid');

        const copy = drawing.duplicateLayerSubtree('mid');

        const copyEq = drawing.getArtefacts().find(x => x.layerId === copy.id && x.sortName === 'Equality') as EqualityArtefact;
        expect(copyEq).toBeDefined();
        expect(copyEq).not.toBe(eq);
        expect(copyEq.children).toHaveLength(2);
        expect(copyEq.children.every(c => c.layerId === copy.id)).toBe(true);
        expect(copyEq.children).not.toContain(a);
        expect(copyEq.children).not.toContain(b);
        expect(eq.children).toEqual([a, b]);
    });

    it('deep-copies artefact data', () => {
        const drawing = makeDrawing();
        drawing.addLayer('mid', 'Mid', 'root');
        const original = drawing.newArtefact('category.Vertex', {}, { position: [1, 2], label: 'v0' }, 'mid');

        const copy = drawing.duplicateLayerSubtree('mid');

        const copied = drawing.getArtefacts().find(x => x.layerId === copy.id)!;
        copied.data.position = [9, 9];
        copied.data.label = 'renamed';

        expect(original.data.position).toEqual([1, 2]);
        expect(original.data.label).toBe('v0');
    });

    it('mints layer ids that do not collide with existing ones', () => {
        const drawing = makeDrawing();
        drawing.addLayer('layer-1', 'Take One', 'root');

        const first = drawing.duplicateLayerSubtree('layer-1');
        const second = drawing.duplicateLayerSubtree('layer-1');

        expect(first.id).not.toBe('layer-1');
        expect(second.id).not.toBe(first.id);
        expect(drawing.getAllLayers().filter(l => l.id === first.id)).toHaveLength(1);
    });

    it('rejects an unknown layer', () => {
        expect(() => makeDrawing().duplicateLayerSubtree('nope'))
            .toThrowError(/Consistency Check Failed/);
    });
});
