import {
    Drawing,
    DrawingStore,
    SortStore,
    type Artefact
} from '../index.svelte.ts';
import { registerDefaultSorts as registerSorts, defaultHrxText, defaultStructureNames } from './defaultHrx';
import { loadHrxArchive } from '../hrx/load';

export interface DemoContext {
    sortStore: SortStore;
    drawing: Drawing;
    drawingStore: DrawingStore;
}

export function registerDefaultSorts(sortStore: SortStore, drawingStore?: DrawingStore): void {
    registerSorts(sortStore, drawingStore);
}

/**
 * Load the default HRX archive (structures/sorts/modules/drawings) into fresh stores.
 * Used by tests that need the default workspace content.
 */
export function loadDefaultArchive(
    sortStore: SortStore = new SortStore(),
    drawingStore: DrawingStore = new DrawingStore()
): { sortStore: SortStore; drawingStore: DrawingStore; initialDrawingName: string } {
    const result = loadHrxArchive(defaultHrxText(), sortStore, drawingStore);
    return { sortStore, drawingStore, initialDrawingName: result.drawings[0]?.name ?? '' };
}

export { defaultHrxText, defaultStructureNames };

export function newDemoContext(): DemoContext {
    const sortStore = new SortStore();
    const drawingStore = new DrawingStore();
    registerDefaultSorts(sortStore, drawingStore);
    return {
        sortStore,
        drawing: new Drawing(sortStore),
        drawingStore
    };
}

export function buildDemo(ctx: DemoContext): DemoContext {
    const { sortStore, drawing, drawingStore } = ctx;
    registerDefaultSorts(sortStore, drawingStore);

    // 2. Set up Layer Tree hierarchy for Demo
    // Root Layer ("root") is automatically initialized by Drawing
    const rootLayer = drawing.getLayer('root')!;
    rootLayer.name = 'Root Layer';
    rootLayer.color = '#3498db';
    rootLayer.colorEnabled = false;

    // Child Layer 1 above Root Layer
    drawing.addLayer('layer-1', 'Child Layer 1', 'root', '#e74c3c', true);

    // Child Layer 2 above Child Layer 1
    drawing.addLayer('layer-2', 'Child Layer 2', 'layer-1', '#2ecc71', true);

    // 3. Instantiate Artefacts
    // Vertices in Root Layer
    const v0 = drawing.newArtefact('category.Vertex', {}, { position: [200, 300], label: 'v0' }, 'root');
    const v1 = drawing.newArtefact('category.Vertex', {}, { position: [600, 300], label: 'v1' }, 'root');
    const v2 = drawing.newArtefact('category.Vertex', {}, { position: [400, 150], label: 'v2' }, 'root');

    // Move edge e0 into the Root Layer (source & target v0, v1 are in Root)
    const e0 = drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 4, bend: 0, label: 'e0' }, 'root');

    // Edges e1, e2 in Child Layer 1 (referencing Root Layer vertices v0, v1, v2)
    // e1's isMono artefact lives in layer-2 (a descendant of e1's layer), so it shows as active when layer-2 is focused
    const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, bend: 30, label: 'e1' }, 'layer-1');
    const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v0 }, { width: 2, bend: 0, label: 'e2' }, 'layer-1');
    drawing.newArtefact('category.isMono', { arrow: e1 }, {}, 'layer-2');

    // The triangle's endpoints are identified by these equalities, so they must
    // exist before its equation validation runs.
    drawing.newEqualityArtefact([v0, v1], 'root');
    drawing.newEqualityArtefact([v1, v2], 'root');

    // --- Square Graph for Pullback Demo ---

    // Square vertices in Root Layer
    const sq_v0 = drawing.newArtefact('category.Vertex', {}, { position: [400, 400], label: 'A' }, 'root');
    const sq_v1 = drawing.newArtefact('category.Vertex', {}, { position: [600, 400], label: 'B' }, 'root');
    const sq_v2 = drawing.newArtefact('category.Vertex', {}, { position: [400, 550], label: 'C' }, 'root');
    const sq_v3 = drawing.newArtefact('category.Vertex', {}, { position: [600, 550], label: 'D' }, 'root');

    // Projections p1, p2, q1, q2 in Child Layer 1
    const p1 = drawing.newArtefact('category.Edge', { source: sq_v0, target: sq_v1 }, { width: 2, bend: 0, label: 'p1' }, 'layer-1');
    const p2 = drawing.newArtefact('category.Edge', { source: sq_v0, target: sq_v2 }, { width: 2, bend: 0, label: 'p2' }, 'layer-1');
    const q1 = drawing.newArtefact('category.Edge', { source: sq_v1, target: sq_v3 }, { width: 2, bend: 0, label: 'q1' }, 'layer-1');
    const q2 = drawing.newArtefact('category.Edge', { source: sq_v2, target: sq_v3 }, { width: 2, bend: 0, label: 'q2' }, 'layer-1');

    // The Pullback artefact itself in Child Layer 2 (referencing Layer 1 edges)
    drawing.newArtefact('category.Pullback', { p1, p2, q1, q2 }, {}, 'layer-2');

    // The Triangle artefact (a 2-cell) in Child Layer 2 (referencing edges e1, e2, e0)
    drawing.newArtefact('category.Triangle', { '1': e1, '2': e2, o: e0 }, {}, 'layer-2');

    // Two composable root-layer edges (with their own vertices) so the 'ComposableEdges' rule applies
    const cd0 = drawing.newArtefact('category.Vertex', {}, { position: [450, 650], label: 'cd0' }, 'root');
    const cd1 = drawing.newArtefact('category.Vertex', {}, { position: [550, 650], label: 'cd1' }, 'root');
    const cd2 = drawing.newArtefact('category.Vertex', {}, { position: [650, 650], label: 'cd2' }, 'root');
    drawing.newArtefact('category.Edge', { source: cd0, target: cd1 }, { width: 2, bend: 0, label: 'r1' }, 'root');
    drawing.newArtefact('category.Edge', { source: cd1, target: cd2 }, { width: 2, bend: 0, label: 'r2' }, 'root');

    // 4. Create Equality artefacts (demonstrates same-layer automatic merging)
    drawing.newEqualityArtefact([v2, sq_v0], 'layer-1');

    // Drawing Store & Rule Validation
    drawingStore.addDrawing('Initial Drawing', DrawingStore.cloneDrawing(drawing, sortStore), 'category');

    // Add a leaf child layer to root to satisfy the rule condition
    drawing.addLayer('leaf-layer', 'Leaf Layer', 'root', '#f39c12', true);

    drawingStore.addDrawing('Rule Drawing Demo', DrawingStore.cloneDrawing(drawing, sortStore), 'category');

    // Build a small rule: two composable edges in the root layer
    const ruleDrawing = new Drawing(sortStore);
    const rv0 = ruleDrawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'rv0' }, 'root');
    const rv1 = ruleDrawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'rv1' }, 'root');
    const rv2 = ruleDrawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'rv2' }, 'root');
    ruleDrawing.newArtefact('category.Edge', { source: rv0, target: rv1 }, { width: 2, bend: 0, label: 're1' }, 'root');
    ruleDrawing.newArtefact('category.Edge', { source: rv1, target: rv2 }, { width: 2, bend: 0, label: 're2' }, 'root');
    ruleDrawing.addLayer('rule-pattern', 'Rule Pattern', 'root');
    ruleDrawing.newArtefact('category.Edge', { source: rv0, target: rv2 }, { width: 2, bend: 0, label: 're3' }, 'rule-pattern');
    ruleDrawing.setIsRule(true);
    drawingStore.addDrawing('ComposableEdges', ruleDrawing, 'category');

    // Rule whose isMono artefact leaves from a child layer: matching must NOT require it in the host
    const ruleIsMonoInChildLayer = new Drawing(sortStore);
    const fv0 = ruleIsMonoInChildLayer.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'fv0' }, 'root');
    const fv1 = ruleIsMonoInChildLayer.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'fv1' }, 'root');
    const fv2 = ruleIsMonoInChildLayer.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'fv2' }, 'root');
    ruleIsMonoInChildLayer.newArtefact('category.Edge', { source: fv0, target: fv1 }, { width: 2, bend: 0, label: 'fe1' }, 'root');
    const ffe2 = ruleIsMonoInChildLayer.newArtefact('category.Edge', { source: fv1, target: fv2 }, { width: 2, bend: 0, label: 'fe2' }, 'root');
    ruleIsMonoInChildLayer.addLayer('isMono-conclusion', 'IsMono Conclusion', 'root');
    ruleIsMonoInChildLayer.newArtefact('category.Edge', { source: fv0, target: fv2 }, { width: 2, bend: 0, label: 'fe3' }, 'isMono-conclusion');
    ruleIsMonoInChildLayer.newArtefact('category.isMono', { arrow: ffe2 }, {}, 'isMono-conclusion');
    ruleIsMonoInChildLayer.setIsRule(true);
    drawingStore.addDrawing('IsMonoInChildLayer', ruleIsMonoInChildLayer, 'category');

    // Control: an isMono artefact in the root layer IS required for matching
    const ruleIsMonoInRoot = new Drawing(sortStore);
    const rfv0 = ruleIsMonoInRoot.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'rfv0' }, 'root');
    const rfv1 = ruleIsMonoInRoot.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'rfv1' }, 'root');
    const rfv2 = ruleIsMonoInRoot.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'rfv2' }, 'root');
    ruleIsMonoInRoot.newArtefact('category.Edge', { source: rfv0, target: rfv1 }, { width: 2, bend: 0, label: 'rfe1' }, 'root');
    const rfe2 = ruleIsMonoInRoot.newArtefact('category.Edge', { source: rfv1, target: rfv2 }, { width: 2, bend: 0, label: 'rfe2' }, 'root');
    ruleIsMonoInRoot.newArtefact('category.isMono', { arrow: rfe2 }, {}, 'root');
    ruleIsMonoInRoot.addLayer('isMono-root-conclusion', 'Root IsMono Conclusion', 'root');
    ruleIsMonoInRoot.newArtefact('category.Edge', { source: rfv0, target: rfv2 }, { width: 2, bend: 0, label: 'rfe3' }, 'isMono-root-conclusion');
    ruleIsMonoInRoot.setIsRule(true);
    drawingStore.addDrawing('IsMonoInRoot', ruleIsMonoInRoot, 'category');

    // Rule whose child layer contains an equality: matching must ignore it
    const ruleWithChildEq = new Drawing(sortStore);
    const cev0 = ruleWithChildEq.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cev0' }, 'root');
    const cev1 = ruleWithChildEq.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'cev1' }, 'root');
    const cev2 = ruleWithChildEq.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'cev2' }, 'root');
    ruleWithChildEq.newArtefact('category.Edge', { source: cev0, target: cev1 }, { width: 2, bend: 0, label: 'ce1' }, 'root');
    ruleWithChildEq.newArtefact('category.Edge', { source: cev1, target: cev2 }, { width: 2, bend: 0, label: 'ce2' }, 'root');
    ruleWithChildEq.addLayer('rule-pattern-eq', 'Rule Pattern', 'root');
    ruleWithChildEq.newArtefact('category.Edge', { source: cev0, target: cev2 }, { width: 2, bend: 0, label: 'ce3' }, 'rule-pattern-eq');
    ruleWithChildEq.newEqualityArtefact([cev0, cev1], 'rule-pattern-eq');
    ruleWithChildEq.setIsRule(true);
    drawingStore.addDrawing('ComposableEdgesChildEq', ruleWithChildEq, 'category');

    // Rule whose child-layer equality is not provably equal in the host: still applicable, equality is added
    const ruleChildEqApply = new Drawing(sortStore);
    const qv0 = ruleChildEqApply.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'qv0' }, 'root');
    const qv1 = ruleChildEqApply.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'qv1' }, 'root');
    const qv2 = ruleChildEqApply.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'qv2' }, 'root');
    const qe1 = ruleChildEqApply.newArtefact('category.Edge', { source: qv0, target: qv1 }, { width: 2, bend: 0, label: 'qe1' }, 'root');
    const qe2 = ruleChildEqApply.newArtefact('category.Edge', { source: qv1, target: qv2 }, { width: 2, bend: 0, label: 'qe2' }, 'root');
    ruleChildEqApply.addLayer('conclusion', 'Conclusion', 'root');
    ruleChildEqApply.newArtefact('category.Edge', { source: qv0, target: qv2 }, { width: 2, bend: 0, label: 'qe3' }, 'conclusion');
    ruleChildEqApply.newEqualityArtefact([qv0, qv1, qv2], 'conclusion');
    ruleChildEqApply.newEqualityArtefact([qe1, qe2], 'conclusion');
    ruleChildEqApply.setIsRule(true);
    drawingStore.addDrawing('ChildEqApply', ruleChildEqApply, 'category');

    // Build a second-order rule: the root layer holds two composable edges, the
    // conclusion layer (leaf child of root) holds the composed edge, and a premise
    // layer A (with its own child layer B) is ignored during first-order application.
    const secondOrderRule = new Drawing(sortStore);
    const sv0 = secondOrderRule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'sv0' }, 'root');
    const sv1 = secondOrderRule.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'sv1' }, 'root');
    const sv2 = secondOrderRule.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'sv2' }, 'root');

    // Conclusion layer (leaf child of root)
    secondOrderRule.addLayer('conclusion2', 'Conclusion', 'root');
    const sfe = secondOrderRule.newArtefact('category.Edge', { source: sv0, target: sv1 }, { width: 2, bend: 0, label: 'sf' }, 'root');
    secondOrderRule.newArtefact('category.Edge', { source: sv1, target: sv2 }, { width: 2, bend: 0, label: 'sg' }, 'root');
    secondOrderRule.newArtefact('category.Edge', { source: sv0, target: sv2 }, { width: 2, bend: 0, label: 'sh' }, 'conclusion2');
    secondOrderRule.newArtefact('category.isMono', { arrow: sfe }, {}, 'conclusion2');

    // Premise layer A (child of root) with child layer B
    secondOrderRule.addLayer('premise-a', 'Premise A', 'root');
    const sdv = secondOrderRule.newArtefact('category.Vertex', {}, { position: [150, 150], label: 'sdv' }, 'premise-a');
    secondOrderRule.addLayer('premise-b', 'Premise B', 'premise-a');
    secondOrderRule.newArtefact('category.Edge', { source: sdv, target: sv1 }, { width: 2, bend: 0, label: 'sb' }, 'premise-b');

    secondOrderRule.setIsRule(true);
    drawingStore.addDrawing('SecondOrderComp', secondOrderRule, 'category');

    // Rule matching up to host equalities: two triangles sharing one edge may match
    // host triangles whose edges are distinct but provably equal
    function buildTrianglePairHost(
        host: Drawing,
        mode: 'shared' | 'equal' | 'distinct'
    ): void {
        const mkVertex = (label: string) => host.newArtefact('category.Vertex', {}, { position: [0, 0], label }, 'root');
        const mkEdge = (label: string, source: Artefact, target: Artefact) =>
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

    // Rule: two triangles in the root layer sharing the same edge 'pe_o'
    const eqMatchRule = new Drawing(sortStore);
    buildTrianglePairHost(eqMatchRule, 'shared');
    eqMatchRule.addLayer('rule-pattern', 'Rule Pattern', 'root');
    eqMatchRule.setIsRule(true);
    drawingStore.addDrawing('SharedEdgeTriangles', eqMatchRule, 'category');

    // Simple startup drawing: two vertices, one edge between them, one isMono on that edge
    const simpleMono = new Drawing(sortStore);
    const smv0 = simpleMono.newArtefact('category.Vertex', {}, { position: [200, 300], label: 'smv0' }, 'root');
    const smv1 = simpleMono.newArtefact('category.Vertex', {}, { position: [600, 300], label: 'smv1' }, 'root');
    const sme0 = simpleMono.newArtefact('category.Edge', { source: smv0, target: smv1 }, { width: 4, bend: 0, label: 'sme0' }, 'root');
    simpleMono.newArtefact('category.isMono', { arrow: sme0 }, {}, 'root');
    drawingStore.addDrawing('SimpleMono', simpleMono, 'category');

    return ctx;
}
