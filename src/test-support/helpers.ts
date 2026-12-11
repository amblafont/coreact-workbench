import { Drawing, DrawingStore, SortStore, type AttributeType } from '../index.svelte.ts';
import { defaultCategoryStructure, registerDefaultSorts } from './defaultHrx';

export function newSortStore(): SortStore {
    const sortStore = new SortStore();
    registerDefaultSorts(sortStore);
    return sortStore;
}

export function makeDrawing(): Drawing {
    return new Drawing(newSortStore());
}

export function makeStore(): DrawingStore {
    const store = new DrawingStore();
    store.setStructure(defaultCategoryStructure());
    return store;
}

export interface FlatSortStoreOptions {
    /** Give Edge and Triangle the bend sliders the HRX round-trip tests serialize. */
    sliders?: boolean;
    /** Attach drawing sources, as the HRX codec tests expect. */
    sources?: boolean;
}

/**
 * Sorts declared outside any structure, i.e. the flat `sorts.json` layout.
 * The HRX codec tests need drawing sources and bend sliders; the sort-equation
 * tests need only the equations.
 */
export function flatSortStore(options: FlatSortStoreOptions = {}): SortStore {
    const { sliders = false, sources = false } = options;
    const sortStore = new SortStore();
    const bend: AttributeType | null = sliders ? { type: 'slider', min: -500, max: 500, default: 0 } : null;

    sortStore.newSort('Vertex', {}, { position: 'position' }, () => null);
    if (sources) {
        sortStore.setSortSource('Vertex', { drawBody: 'return 1;', requires: [] });
    }
    sortStore.newSort('Edge', { source: 'Vertex', target: 'Vertex' }, bend ? { width: 'number', bend } : { width: 'number' }, () => null);
    if (sources) {
        sortStore.setSortSource('Edge', { drawBody: 'return 1;', requires: [] });
    }
    sortStore.newSort('Triangle', { '1': 'Edge', '2': 'Edge', o: 'Edge' }, bend ? { bend } : {}, () => null, undefined, [
        '1.source = o.source',
        '1.target = 2.source',
        '2.target = o.target'
    ]);
    if (sources) {
        sortStore.setSortSource('Triangle', { drawBody: 'return 1;', requires: [] });
    }
    return sortStore;
}

export function makeVertex(drawing: Drawing, label: string): ReturnType<Drawing['newArtefact']> {
    return drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label }, 'root');
}

export function makeEdge(
    drawing: Drawing,
    label: string,
    source: ReturnType<Drawing['newArtefact']>,
    target: ReturnType<Drawing['newArtefact']>,
    layerId: string = 'root'
): ReturnType<Drawing['newArtefact']> {
    return drawing.newArtefact('category.Edge', { source, target }, { width: 2, bend: 0, label }, layerId);
}

export interface CompRule {
    rule: Drawing;
    edges: { re1: ReturnType<Drawing['newArtefact']>; re2: ReturnType<Drawing['newArtefact']> };
}

export function buildComposableEdgesRule(): CompRule {
    const drawing = makeDrawing();
    const v0 = makeVertex(drawing, 'rv0');
    const v1 = makeVertex(drawing, 'rv1');
    const v2 = makeVertex(drawing, 'rv2');
    const re1 = makeEdge(drawing, 're1', v0, v1);
    const re2 = makeEdge(drawing, 're2', v1, v2);
    drawing.addLayer('rule-pattern', 'Rule Pattern', 'root');
    makeEdge(drawing, 're3', v0, v2, 'rule-pattern');
    drawing.setIsRule(true);
    return { rule: drawing, edges: { re1, re2 } };
}

export function buildComposableHost(): { host: Drawing; edges: { he1: ReturnType<Drawing['newArtefact']>; he2: ReturnType<Drawing['newArtefact']> } } {
    const host = makeDrawing();
    const v0 = makeVertex(host, 'hv0');
    const v1 = makeVertex(host, 'hv1');
    const v2 = makeVertex(host, 'hv2');
    const he1 = makeEdge(host, 'he1', v0, v1);
    const he2 = makeEdge(host, 'he2', v1, v2);
    return { host, edges: { he1, he2 } };
}

export function buildIsMonoInChildLayerRule(): Drawing {
    const drawing = makeDrawing();
    const fv0 = makeVertex(drawing, 'fv0');
    const fv1 = makeVertex(drawing, 'fv1');
    const fv2 = makeVertex(drawing, 'fv2');
    makeEdge(drawing, 'fe1', fv0, fv1);
    const fe2 = drawing.newArtefact('category.Edge', { source: fv1, target: fv2 }, { width: 2, bend: 0, label: 'fe2' }, 'root');
    drawing.addLayer('isMono-conclusion', 'IsMono Conclusion', 'root');
    drawing.newArtefact('category.Edge', { source: fv0, target: fv2 }, { width: 2, bend: 0, label: 'fe3' }, 'isMono-conclusion');
    drawing.newArtefact('category.isMono', { arrow: fe2 }, {}, 'isMono-conclusion');
    drawing.setIsRule(true);
    return drawing;
}

export function buildIsMonoOnlyConclusionRule(): Drawing {
    const drawing = makeDrawing();
    const fv0 = makeVertex(drawing, 'fv0');
    const fv1 = makeVertex(drawing, 'fv1');
    const fv2 = makeVertex(drawing, 'fv2');
    makeEdge(drawing, 'fe1', fv0, fv1);
    const fe2 = drawing.newArtefact('category.Edge', { source: fv1, target: fv2 }, { width: 2, bend: 0, label: 'fe2' }, 'root');
    drawing.addLayer('isMono-conclusion', 'IsMono Conclusion', 'root');
    drawing.newArtefact('category.isMono', { arrow: fe2 }, {}, 'isMono-conclusion');
    drawing.setIsRule(true);
    return drawing;
}

export function buildIsMonoInRootRule(): Drawing {
    const drawing = makeDrawing();
    const rfv0 = makeVertex(drawing, 'rfv0');
    const rfv1 = makeVertex(drawing, 'rfv1');
    const rfv2 = makeVertex(drawing, 'rfv2');
    makeEdge(drawing, 'rfe1', rfv0, rfv1);
    const rfe2 = drawing.newArtefact('category.Edge', { source: rfv1, target: rfv2 }, { width: 2, bend: 0, label: 'rfe2' }, 'root');
    drawing.newArtefact('category.isMono', { arrow: rfe2 }, {}, 'root');
    drawing.addLayer('isMono-root-conclusion', 'Root IsMono Conclusion', 'root');
    makeEdge(drawing, 'rfe3', rfv0, rfv2);
    drawing.setIsRule(true);
    return drawing;
}

export function buildChildEqRule(): Drawing {
    const drawing = makeDrawing();
    const qv0 = makeVertex(drawing, 'qv0');
    const qv1 = makeVertex(drawing, 'qv1');
    const qv2 = makeVertex(drawing, 'qv2');
    const qe1 = makeEdge(drawing, 'qe1', qv0, qv1);
    const qe2 = makeEdge(drawing, 'qe2', qv1, qv2);
    drawing.addLayer('conclusion', 'Conclusion', 'root');
    makeEdge(drawing, 'qe3', qv0, qv2, 'conclusion');
    drawing.newEqualityArtefact([qv0, qv1, qv2], 'conclusion');
    drawing.newEqualityArtefact([qe1, qe2], 'conclusion');
    drawing.setIsRule(true);
    return drawing;
}

/**
 * A first-order rule whose child layer holds a single equality artefact and
 * nothing else, i.e. an equality rule: applying it asserts an equality between
 * the two matched host artefacts and creates nothing else.
 */
export function buildEqualityOnlyRule(): Drawing {
    const drawing = makeDrawing();
    const qv0 = makeVertex(drawing, 'qv0');
    const qv1 = makeVertex(drawing, 'qv1');
    const qv2 = makeVertex(drawing, 'qv2');
    makeEdge(drawing, 'qe1', qv0, qv1);
    makeEdge(drawing, 'qe2', qv1, qv2);
    drawing.addLayer('conclusion', 'Conclusion', 'root');
    drawing.newEqualityArtefact([qv0, qv1], 'conclusion');
    drawing.setIsRule(true);
    return drawing;
}

/**
 * An equality rule asserting that the two ends of every edge it matches are
 * equal. On a path of two edges it has two applications, so applying it once
 * asserts one equality and the other one is left for a further pass.
 */
export function buildEdgeEndpointEqualityRule(): Drawing {
    const drawing = makeDrawing();
    const qv0 = makeVertex(drawing, 'qv0');
    const qv1 = makeVertex(drawing, 'qv1');
    makeEdge(drawing, 'qe1', qv0, qv1);
    drawing.addLayer('conclusion', 'Conclusion', 'root');
    drawing.newEqualityArtefact([qv0, qv1], 'conclusion');
    drawing.setIsRule(true);
    return drawing;
}

/**
 * An equality rule whose three pattern vertices are asserted equal in one go.
 * On a host with fewer vertices than the pattern it has no injective match, so
 * it can only be applied with injectivity off.
 */
export function buildNonInjectiveEqualityRule(): Drawing {
    const drawing = makeDrawing();
    const qv0 = makeVertex(drawing, 'qv0');
    const qv1 = makeVertex(drawing, 'qv1');
    const qv2 = makeVertex(drawing, 'qv2');
    drawing.addLayer('conclusion', 'Conclusion', 'root');
    drawing.newEqualityArtefact([qv0, qv1, qv2], 'conclusion');
    drawing.setIsRule(true);
    return drawing;
}

/**
 * An equality rule whose pattern is a three-vertex path, asserting the three
 * vertices equal. It only matches a host whose second edge starts at a vertex
 * that is merely provably equal to the end of the first edge, i.e. it needs
 * flexible matching.
 */
export function buildFlexibleEqualityRule(): Drawing {
    const drawing = makeDrawing();
    const qv0 = makeVertex(drawing, 'qv0');
    const qv1 = makeVertex(drawing, 'qv1');
    const qv2 = makeVertex(drawing, 'qv2');
    makeEdge(drawing, 'qe1', qv0, qv1);
    makeEdge(drawing, 'qe2', qv1, qv2);
    drawing.addLayer('conclusion', 'Conclusion', 'root');
    drawing.newEqualityArtefact([qv0, qv1, qv2], 'conclusion');
    drawing.setIsRule(true);
    return drawing;
}

export function buildSecondOrderRule(): Drawing {
    const drawing = makeDrawing();
    const sv0 = makeVertex(drawing, 'sv0');
    const sv1 = makeVertex(drawing, 'sv1');
    const sv2 = makeVertex(drawing, 'sv2');
    drawing.addLayer('conclusion2', 'Conclusion', 'root');
    const sfe = drawing.newArtefact('category.Edge', { source: sv0, target: sv1 }, { width: 2, bend: 0, label: 'sf' }, 'root');
    makeEdge(drawing, 'sg', sv1, sv2);
    drawing.newArtefact('category.Edge', { source: sv0, target: sv2 }, { width: 2, bend: 0, label: 'sh' }, 'conclusion2');
    drawing.newArtefact('category.isMono', { arrow: sfe }, {}, 'conclusion2');
    drawing.addLayer('premise-a', 'Premise A', 'root');
    const sdv = drawing.newArtefact('category.Vertex', {}, { position: [150, 150], label: 'sdv' }, 'premise-a');
    drawing.addLayer('premise-b', 'Premise B', 'premise-a');
    drawing.newArtefact('category.Edge', { source: sdv, target: sv1 }, { width: 2, bend: 0, label: 'sb' }, 'premise-b');
    drawing.setIsRule(true);
    return drawing;
}

export function buildTrianglePairHost(
    host: Drawing,
    mode: 'shared' | 'equal' | 'distinct'
): void {
    const mkVertex = (label: string) => host.newArtefact('category.Vertex', {}, { position: [0, 0], label }, 'root');
    const mkEdge = (label: string, source: ReturnType<Drawing['newArtefact']>, target: ReturnType<Drawing['newArtefact']>) =>
        host.newArtefact('category.Edge', { source, target }, { width: 2, bend: 0, label }, 'root');

    // Loops on one vertex automatically satisfy the Triangle equations,
    // leaving only the edge-identity matching behaviour under test.
    const v0 = mkVertex('v0');

    const o = mkEdge('o', v0, v0);
    const o2 = mode === 'shared' ? o : mkEdge('o2', v0, v0);
    const a1 = mkEdge('a1', v0, v0);
    const a2 = mkEdge('a2', v0, v0);
    const b1 = mkEdge('b1', v0, v0);
    const b2 = mkEdge('b2', v0, v0);

    host.newArtefact('category.Triangle', { '1': a1, '2': a2, o }, {}, 'root');
    host.newArtefact('category.Triangle', { '1': b1, '2': b2, o: o2 }, {}, 'root');

    if (mode === 'equal') {
        host.newEqualityArtefact([o, o2], 'root');
    }
}

export function buildSharedEdgeTrianglesRule(): Drawing {
    const drawing = makeDrawing();
    buildTrianglePairHost(drawing, 'shared');
    drawing.addLayer('rule-pattern', 'Rule Pattern', 'root');
    drawing.setIsRule(true);
    return drawing;
}
