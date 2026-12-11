import { describe, it, expect } from 'vitest';
import {
    findRuleApplications,
    findFirstOrderRuleApplications,
    findSecondOrderRuleApplications,
    applyFirstOrderRule,
    applySecondOrderRule,
    generateFirstOrderReverseRules,
    filterRedundantRuleApplications,
    filterNoProgressRuleApplications,
    filterSolvesGoalRuleApplications,
    isEqualityRule,
    EqualityArtefact,
    orderPatternBySort,
    sortRankMap,
    type Artefact,
    type Drawing,
    type RuleApplication
} from '../index.svelte.ts';
import {
    makeDrawing,
    makeVertex,
    makeEdge,
    buildComposableEdgesRule,
    buildComposableHost,
    buildIsMonoInChildLayerRule,
    buildIsMonoInRootRule,
    buildChildEqRule,
    buildEqualityOnlyRule,
    buildFlexibleEqualityRule,
    buildNonInjectiveEqualityRule,
    buildSecondOrderRule,
    buildTrianglePairHost,
    buildSharedEdgeTrianglesRule
} from '../test-support/helpers';

describe('first-order rule matching', () => {
    it('finds an application for two composable edges', () => {
        const { rule } = buildComposableEdgesRule();
        const { host } = buildComposableHost();
        const apps = findRuleApplications(rule, host);
        expect(apps.length).toBeGreaterThanOrEqual(1);
    });

    it('restricts matches to those involving all required artefacts', () => {
        const { rule } = buildComposableEdgesRule();
        const { host, edges } = buildComposableHost();
        const vertices = host.getArtefacts().filter(a => a.sortName === 'category.Vertex');
        const unrelated = makeVertex(host, 'unrelated');

        expect(findRuleApplications(rule, host)).toHaveLength(1);
        expect(findRuleApplications(rule, host, { mustInvolve: [edges.he1] })).toHaveLength(1);
        // A dependency of a matched image counts as involved.
        expect(findRuleApplications(rule, host, { mustInvolve: [vertices[0]] })).toHaveLength(1);
        expect(findRuleApplications(rule, host, { mustInvolve: [edges.he1, edges.he2, vertices[2]] })).toHaveLength(1);
        expect(findRuleApplications(rule, host, { mustInvolve: [edges.he1, unrelated] })).toHaveLength(0);
        expect(findRuleApplications(rule, host, { mustInvolve: [unrelated] })).toHaveLength(0);
    });

    it('applies the artefact restriction before the application limit', () => {
        const rule = makeDrawing();
        const rv = makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        for (let i = 0; i < 12; i++) {
            makeVertex(host, `v${i}`);
        }
        const target = host.getArtefacts()[5];

        const apps = findFirstOrderRuleApplications(rule, host, { mustInvolve: [target] }, 3);
        expect(apps).toHaveLength(1);
        expect(apps[0].matchedArtefacts.get(rv)).toBe(target);
    });

    it('rejects an empty match that does not involve the required artefacts', () => {
        const rule = makeDrawing();
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);
        const host = makeDrawing();
        const vertex = makeVertex(host, 'v');

        expect(findFirstOrderRuleApplications(rule, host)).toHaveLength(1);
        expect(findFirstOrderRuleApplications(rule, host, { mustInvolve: [vertex] })).toHaveLength(0);
    });

    it('can stop after a requested number of applications', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const count = 12;
        for (let i = 0; i < count; i++) {
            makeVertex(host, `v${i}`);
        }

        const all = findFirstOrderRuleApplications(rule, host);
        expect(all).toHaveLength(count);

        const limited = findFirstOrderRuleApplications(rule, host, {}, 11);
        expect(limited).toHaveLength(11);

        const key = (app: RuleApplication) => [...app.matchedArtefacts]
            .map(([pattern, image]) => `${pattern.data.label}->${image.data.label}`)
            .sort()
            .join('|');
        expect(limited.map(key)).toEqual(all.slice(0, 11).map(key));
    });

    it('assigns a scarce dependent before its dependencies via forward constraints', () => {
        const rule = makeDrawing();
        rule.sortStore.newSort('Tag', { arrow: 'category.Edge' }, {}, () => null);
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        const re = makeEdge(rule, 're', rv0, rv1);
        rule.newArtefact('Tag', { arrow: re }, {}, 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        host.sortStore.newSort('Tag', { arrow: 'category.Edge' }, {}, () => null);
        const hv0 = makeVertex(host, 'hv0');
        const hv1 = makeVertex(host, 'hv1');
        const hv2 = makeVertex(host, 'hv2');
        const hv3 = makeVertex(host, 'hv3');
        makeEdge(host, 'he0', hv0, hv1);
        const he1 = makeEdge(host, 'he1', hv2, hv3);
        host.newArtefact('Tag', { arrow: he1 }, {}, 'root');

        // The Tag is the only host artefact of its sort, so it is assigned first
        // and forces re -> he1, rv0 -> hv2 and rv1 -> hv3 before any Vertex or
        // Edge candidates are enumerated.
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps).toHaveLength(1);
        expect(apps[0].matchedArtefacts.get(re)).toBe(he1);
        expect(apps[0].matchedArtefacts.get(rv0)).toBe(hv2);
        expect(apps[0].matchedArtefacts.get(rv1)).toBe(hv3);
        expect(findFirstOrderRuleApplications(rule, host, { mustInvolve: [hv3] })).toHaveLength(1);
    });

    it('matches a rule whose isMono artefact leaves from a child layer without requiring isMono in the host', () => {
        const rule = buildIsMonoInChildLayerRule();
        const { host } = buildComposableHost();
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);
    });

    it('requires an isMono artefact in the rule root layer to be present in the host', () => {
        const rule = buildIsMonoInRootRule();
        const { host } = buildComposableHost();
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(0);
    });
});

describe('artefact filter inside the search', () => {
    it('returns exactly the filtered results for every subset of required artefacts', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        makeEdge(rule, 're', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const h0 = makeVertex(host, 'h0');
        const h1 = makeVertex(host, 'h1');
        const h2 = makeVertex(host, 'h2');
        const he0 = makeEdge(host, 'he0', h0, h1);
        const he1 = makeEdge(host, 'he1', h1, h2);
        const hostArts = [h0, h1, h2, he0, he1];

        const key = (app: RuleApplication) => [...app.matchedArtefacts]
            .map(([pattern, image]) => `${pattern.data.label}->${image.data.label}`)
            .sort()
            .join('|');

        for (const options of [{}, { injective: false }]) {
            const all = findFirstOrderRuleApplications(rule, host, options);
            expect(all.length).toBeGreaterThan(1);
            for (let mask = 1; mask < 1 << hostArts.length; mask++) {
                const subset = hostArts.filter((_, idx) => mask & (1 << idx));
                const actual = findFirstOrderRuleApplications(rule, host, { ...options, mustInvolve: subset });
                const expected = all.filter(app => subset.every(a => app.hostArtefacts.has(a)));
                expect(actual.map(key).sort()).toEqual(expected.map(key).sort());
            }
        }
    });

    it('rejects a required artefact no slot can ever cover', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const h0 = makeVertex(host, 'h0');
        const h1 = makeVertex(host, 'h1');
        const edge = makeEdge(host, 'he', h0, h1);

        expect(findFirstOrderRuleApplications(rule, host)).toHaveLength(2);
        expect(findFirstOrderRuleApplications(rule, host, { mustInvolve: [edge] })).toHaveLength(0);
    });

    it('keeps a required artefact whose only match is an equal-class duplicate', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rv');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hb = makeVertex(host, 'hb');
        const hc = makeVertex(host, 'hc');
        host.newEqualityArtefact([hb, hc], 'root');

        // Without the filter, flexible dedup keeps the first representative.
        expect(findFirstOrderRuleApplications(rule, host, { flexible: true })).toHaveLength(1);

        // Requiring hc must not let that dedup discard hc as a duplicate of hb:
        // coverage uses object identity, so only hc's application qualifies.
        const apps = findFirstOrderRuleApplications(rule, host, { flexible: true, mustInvolve: [hc] });
        expect(apps).toHaveLength(1);
        expect([...apps[0].matchedArtefacts.values()]).toEqual([hc]);
    });

    it('covers a required dependency at the last slot that can cover it', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        makeEdge(rule, 're', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const h0 = makeVertex(host, 'h0');
        const h1 = makeVertex(host, 'h1');
        makeEdge(host, 'he', h0, h1);

        const apps = findFirstOrderRuleApplications(rule, host, { mustInvolve: [h1] });
        expect(apps).toHaveLength(1);
        expect(apps[0].hostArtefacts.has(h1)).toBe(true);
    });
});

describe('applying first-order rules', () => {
    it('adds the conclusion-layer isMono artefact to the matched host root artefact', () => {
        const rule = buildIsMonoInChildLayerRule();
        const { host } = buildComposableHost();
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        applyFirstOrderRule(rule, host, apps[0]);

        const monoArtefacts = host.getArtefacts().filter(a => a.sortName === 'category.isMono');
        expect(monoArtefacts.length).toBe(1);
        expect(monoArtefacts[0].layerId).toBe('root');
        const arrow = monoArtefacts[0].dependencies['arrow'];
        expect(arrow).toBeDefined();
        expect(arrow.data.label).toBe('he2');
    });

    it('adds an isMono artefact in the root while keeping an existing isMono in a child layer', () => {
        const rule = buildIsMonoInChildLayerRule();
        const host = makeDrawing();
        const omv0 = makeVertex(host, 'omv0');
        const omv1 = makeVertex(host, 'omv1');
        const omv2 = makeVertex(host, 'omv2');
        makeEdge(host, 'ome1', omv0, omv1);
        const ome2 = host.newArtefact('category.Edge', { source: omv1, target: omv2 }, { width: 2, bend: 0, label: 'ome2' }, 'root');
        host.addLayer('mono-layer', 'Mono Layer', 'root');
        host.newArtefact('category.isMono', { arrow: ome2 }, {}, 'mono-layer');

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);
        applyFirstOrderRule(rule, host, apps[0]);

        const monoArtefacts = host.getArtefacts().filter(a => a.sortName === 'category.isMono');
        expect(monoArtefacts.length).toBe(2);
        const rootMonos = monoArtefacts.filter(a => a.layerId === 'root');
        const childMonos = monoArtefacts.filter(a => a.layerId === 'mono-layer');
        expect(rootMonos.length).toBe(1);
        expect(childMonos.length).toBe(1);
        const arrow = rootMonos[0].dependencies['arrow'];
        expect(arrow.data.label).toBe('ome2');
    });

    it('adds conclusion equalities that are not already provable in the host', () => {
        const rule = buildChildEqRule();
        const { host } = buildComposableHost();
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const applied = applyFirstOrderRule(rule, host, apps[0]).artefacts;
        const addedEqualities = applied.filter(a => a.sortName === 'Equality');
        expect(addedEqualities.length).toBe(2);

        const vertexEq = addedEqualities.find(eq => eq instanceof EqualityArtefact && (eq as EqualityArtefact).children.every(c => c.sortName === 'category.Vertex'));
        const edgeEq = addedEqualities.find(eq => eq instanceof EqualityArtefact && (eq as EqualityArtefact).children.every(c => c.sortName === 'category.Edge'));
        expect(vertexEq).toBeInstanceOf(EqualityArtefact);
        expect(edgeEq).toBeInstanceOf(EqualityArtefact);
    });

    it('ignores child-layer equalities during matching', () => {
        const drawing = makeDrawing();
        const cev0 = makeVertex(drawing, 'cev0');
        const cev1 = makeVertex(drawing, 'cev1');
        const cev2 = makeVertex(drawing, 'cev2');
        makeEdge(drawing, 'ce1', cev0, cev1);
        makeEdge(drawing, 'ce2', cev1, cev2);
        drawing.addLayer('rule-pattern-eq', 'Rule Pattern', 'root');
        makeEdge(drawing, 'ce3', cev0, cev2, 'rule-pattern-eq');
        drawing.newEqualityArtefact([cev0, cev1], 'rule-pattern-eq');
        drawing.setIsRule(true);

        const { host } = buildComposableHost();
        const apps = findRuleApplications(drawing, host);
        expect(apps.length).toBeGreaterThanOrEqual(1);
    });
});

describe('second-order rules', () => {
    it('matches and applies on a two-composable-edge host, producing a derived rule', () => {
        const rule = buildSecondOrderRule();
        expect(rule.checkRuleConditions().isRule).toBe(true);

        const { host } = buildComposableHost();
        const apps = findSecondOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const result = applySecondOrderRule(rule, host, apps[0], { hostName: 'SO Host', ruleName: 'SecondOrderComp' });
        expect(result.hostArtefacts.length).toBeGreaterThan(0);
        expect(result.derivedRules.length).toBe(1);

        const dr = result.derivedRules[0];
        expect(dr.drawing.isRule).toBe(false);
        expect(dr.drawing.getArtefacts().some(a => a.data.label === 'sh')).toBe(false);
        expect(host.getArtefacts().some(a => a.data.label === 'sh' && a.layerId === 'root')).toBe(true);

        const hostMonoArtefacts = host.getArtefacts().filter(a => a.sortName === 'category.isMono');
        expect(hostMonoArtefacts.length).toBe(1);
        expect(hostMonoArtefacts[0].layerId).toBe('root');
        const arrow = hostMonoArtefacts[0].dependencies['arrow'];
        expect(arrow.data.label).toBe('he1');
        expect(dr.drawing.getArtefacts().filter(a => a.sortName === 'category.isMono').length).toBe(0);
    });
});

describe('generating first-order reverse rules from second-order rules', () => {
    it('generates one reverse rule per premise layer', () => {
        const rule = buildSecondOrderRule();
        const results = generateFirstOrderReverseRules(rule);

        expect(results.length).toBe(1);
        expect(results[0].premiseName).toBe('Premise A');
    });

    it('reverse rule is a valid first-order rule with merged root and premise goal as conclusion', () => {
        const rule = buildSecondOrderRule();
        const [result] = generateFirstOrderReverseRules(rule);
        const reverse = result.drawing;

        expect(reverse.isRule).toBe(true);
        expect(reverse.checkRuleConditions().isRule).toBe(true);

        const rootLayers = reverse.getAllLayers().filter(l => l.parentId === null);
        expect(rootLayers.length).toBe(1);
        const rootChildren = reverse.getAllLayers().filter(l => l.parentId === rootLayers[0].id);
        expect(rootChildren.length).toBe(1);
        // first-order: exactly one leaf child of root
        const childOfPremise = rootChildren[0];

        // The merged root contains pattern + conclusion + premise artefacts
        const rootArtefacts = reverse.getArtefacts().filter(a => a.layerId === rootLayers[0].id);
        const rootLabels = rootArtefacts.map(a => a.data.label);
        // original root pattern
        expect(rootLabels).toContain('sv0');
        expect(rootLabels).toContain('sf');
        // conclusion artefacts
        expect(rootLabels).toContain('sh');
        expect(rootLabels).toContain('sdv');

        // The conclusion layer is the premise's goal child ('premise-b' artefacts)
        const goalArtefacts = reverse.getArtefacts().filter(a => a.layerId === childOfPremise.id);
        expect(goalArtefacts.some(a => a.data.label === 'sb')).toBe(true);
    });

    it('generated reverse rule can be applied to a host containing the merged root pattern', () => {
        const rule = buildSecondOrderRule();
        const [result] = generateFirstOrderReverseRules(rule);
        const reverse = result.drawing;
        reverse.setIsRule(true);

        // Build a host whose root layer matches the reverse rule's merged root:
        // original pattern (v0,v1,v2, f, g), conclusion (h, isMono f), premise vertex (dv)
        const host = makeDrawing();
        const v0 = makeVertex(host, 'v0');
        const v1 = makeVertex(host, 'v1');
        const v2 = makeVertex(host, 'v2');
        const f = makeEdge(host, 'f', v0, v1);
        makeEdge(host, 'g', v1, v2);
        makeEdge(host, 'h', v0, v2);
        host.newArtefact('category.isMono', { arrow: f }, {}, 'root');
        makeVertex(host, 'dv');

        const apps = findFirstOrderRuleApplications(reverse, host);
        expect(apps.length).toBeGreaterThanOrEqual(1);

        // Applying should add the premise goal edge ('sb' shape: dv -> v1)
        const before = host.getArtefacts().filter(a => a.sortName === 'category.Edge').length;
        const applied = applyFirstOrderRule(reverse, host, apps[0]).artefacts;
        expect(applied.length).toBeGreaterThan(0);
        const after = host.getArtefacts().filter(a => a.sortName === 'category.Edge').length;
        expect(after).toBe(before + 1);
    });

    it('rejects applying reverse-rule generation to a first-order rule', () => {
        const rule = buildIsMonoInChildLayerRule();
        expect(() => generateFirstOrderReverseRules(rule)).toThrowError(/Consistency Check Failed/);
    });
});

describe('Drawing.isReversible', () => {
    it('defaults to false and can be marked on a valid second-order rule', () => {
        const rule = buildSecondOrderRule();
        expect(rule.isReversible).toBe(false);
        rule.setIsReversible(true);
        expect(rule.isReversible).toBe(true);
    });

    it('can be unmarked again', () => {
        const rule = buildSecondOrderRule();
        rule.setIsReversible(true);
        rule.setIsReversible(false);
        expect(rule.isReversible).toBe(false);
    });

    it('rejects marking a first-order rule reversible', () => {
        const rule = buildIsMonoInChildLayerRule();
        expect(() => rule.setIsReversible(true)).toThrowError(/Consistency Check Failed/);
        expect(rule.isReversible).toBe(false);
    });

    it('rejects marking a drawing reversible when it is not marked as a rule', () => {
        const rule = buildSecondOrderRule();
        rule.setIsRule(false);
        expect(() => rule.setIsReversible(true)).toThrowError(/not marked as a rule/);
    });

    it('unmarking the rule flag also clears the reversible flag', () => {
        const rule = buildSecondOrderRule();
        rule.setIsReversible(true);
        rule.setIsRule(false);
        expect(rule.isReversible).toBe(false);
        // Re-marking as a rule does not resurrect the reversible flag.
        rule.setIsRule(true);
        expect(rule.isReversible).toBe(false);
    });
});

describe('rules with an empty root layer', () => {
    it('matches exactly once in any drawing and applies its conclusion', () => {
        const rule = makeDrawing();
        rule.addLayer('conclusion', 'Conclusion', 'root');
        const cv0 = rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'cv0' }, 'conclusion');
        const cv1 = rule.newArtefact('category.Vertex', {}, { position: [1, 0], label: 'cv1' }, 'conclusion');
        rule.newArtefact('category.Edge', { source: cv0, target: cv1 }, { width: 2, bend: 0, label: 'ce' }, 'conclusion');
        rule.setIsRule(true);

        const emptyHost = makeDrawing();
        const emptyApps = findFirstOrderRuleApplications(rule, emptyHost);
        expect(emptyApps.length).toBe(1);
        expect(emptyApps[0].matchedArtefacts.size).toBe(0);
        expect(emptyApps[0].hostArtefacts.size).toBe(0);

        const { host } = buildComposableHost();
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const applied = applyFirstOrderRule(rule, host, apps[0]).artefacts;
        expect(applied.some(a => a.data.label === 'ce' && a.layerId === 'root')).toBe(true);
    });
});

describe('rule structure restrictions', () => {
    it('rejects a rule whose child of the root has 2 children', () => {
        const drawing = makeDrawing();
        makeVertex(drawing, 'bv0');
        drawing.addLayer('bad-conclusion', 'Bad Conclusion', 'root');
        drawing.addLayer('bad-a', 'Bad A', 'root');
        drawing.addLayer('bad-b1', 'Bad B1', 'bad-a');
        drawing.addLayer('bad-b2', 'Bad B2', 'bad-a');

        expect(drawing.checkRuleConditions().isRule).toBe(false);
        expect(() => drawing.setIsRule(true)).toThrowError(/Consistency Check Failed/);
    });
});

describe('matching up to host equalities', () => {
    it('matches a truly shared edge, but not distinct or only provably-equal edges, by default', () => {
        const rule = buildSharedEdgeTrianglesRule();

        const hostShared = makeDrawing();
        buildTrianglePairHost(hostShared, 'shared');

        const hostEqualEdges = makeDrawing();
        buildTrianglePairHost(hostEqualEdges, 'equal');

        const hostDistinctEdges = makeDrawing();
        buildTrianglePairHost(hostDistinctEdges, 'distinct');

        expect(findRuleApplications(rule, hostShared).length).toBe(2);
        expect(findRuleApplications(rule, hostEqualEdges).length).toBe(0);
        expect(findRuleApplications(rule, hostDistinctEdges).length).toBe(0);
    });

    it('flexible matching keeps same-object matches and additionally accepts up-to-equality matches', () => {
        const rule = buildSharedEdgeTrianglesRule();

        const hostShared = makeDrawing();
        buildTrianglePairHost(hostShared, 'shared');

        const hostEqualEdges = makeDrawing();
        buildTrianglePairHost(hostEqualEdges, 'equal');

        expect(findRuleApplications(rule, hostShared, { flexible: true }).length).toBe(2);
        expect(findRuleApplications(rule, hostEqualEdges, { flexible: true }).length).toBe(2);
    });

    it('flexible matching accepts a bigger host structure: a loop matched by equal vertices with an edge between them', () => {
        const rule = makeDrawing();
        const rva = makeVertex(rule, 'rva');
        makeEdge(rule, 'rloop', rva, rva);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hb = makeVertex(host, 'hb');
        const hc = makeVertex(host, 'hc');
        makeEdge(host, 'he', hb, hc);
        host.newEqualityArtefact([hb, hc], 'root');

        expect(findFirstOrderRuleApplications(rule, host).length).toBe(0);
        expect(findFirstOrderRuleApplications(rule, host, { flexible: true }).length).toBe(1);
    });

    it('injective matching rejects distinct rule artefacts mapping to the same host artefact', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'rva');
        makeVertex(rule, 'rvb');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        makeVertex(host, 'hv');

        expect(findFirstOrderRuleApplications(rule, host).length).toBe(0);
        expect(findFirstOrderRuleApplications(rule, host, { injective: false }).length).toBe(1);
    });

    it('rule-root equality artefacts still accept provably equal images even without flexible matching', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        const ra = makeEdge(rule, 'ra', rv0, rv1);
        const rb = makeEdge(rule, 'rb', rv0, rv1);
        rule.newEqualityArtefact([ra, rb], 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'hv0');
        const hv1 = makeVertex(host, 'hv1');
        const hx = makeEdge(host, 'hx', hv0, hv1);
        const hy = makeEdge(host, 'hy', hv0, hv1);
        host.newEqualityArtefact([hx, hy], 'root');

        expect(findFirstOrderRuleApplications(rule, host).length).toBe(2);
        expect(findFirstOrderRuleApplications(rule, host, { flexible: true }).length).toBe(1);
    });
});

describe('redundant match filtering', () => {
    it('filters matches that produce identical host conclusion artefacts (e.g., conclusion only references vertices)', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'a');
        const rv1 = makeVertex(rule, 'b');
        makeEdge(rule, 'e', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'f', rv1, rv0, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'x');
        const hv1 = makeVertex(host, 'y');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv0, hv1);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterRedundantRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(1);
    });

    it('keeps matches that produce distinct host artefacts (e.g., conclusion wraps the matched edge)', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'a');
        const rv1 = makeVertex(rule, 'b');
        const re1 = makeEdge(rule, 'e', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.newArtefact('category.isMono', { arrow: re1 }, {}, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'x');
        const hv1 = makeVertex(host, 'y');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv0, hv1);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterRedundantRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(2);
    });

    it('handles empty effect gracefully', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'a');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        makeVertex(host, 'x');
        makeVertex(host, 'y');

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterRedundantRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(1);
    });
});

describe('no-progress match filtering', () => {
    function buildTriangleRule(): Drawing {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        const rv2 = makeVertex(rule, 'rv2');
        makeEdge(rule, 'u', rv0, rv1);
        makeEdge(rule, 'v', rv1, rv2);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'w', rv0, rv2, 'conclusion');
        rule.setIsRule(true);
        return rule;
    }

    function buildTriangleHost(withThirdEdge: boolean): Drawing {
        const host = makeDrawing();
        const x = makeVertex(host, 'x');
        const y = makeVertex(host, 'y');
        const z = makeVertex(host, 'z');
        const f = makeEdge(host, 'f', x, y);
        const g = makeEdge(host, 'g', y, z);
        if (withThirdEdge) {
            const h = makeEdge(host, 'h', x, z);
            host.newArtefact('category.Triangle', { '1': f, '2': g, o: h }, {}, 'root');
        }
        return host;
    }

    it('filters a match whose conclusion edge is already present in the host root layer', () => {
        const rule = buildTriangleRule();
        const host = buildTriangleHost(true);
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    it('keeps a match whose conclusion edge is genuinely new', () => {
        const rule = buildTriangleRule();
        const host = buildTriangleHost(false);
        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(1);
    });

    it('is independent of the redundant-match filter', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'a');
        const rv1 = makeVertex(rule, 'b');
        makeEdge(rule, 'e', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'f', rv1, rv0, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'x');
        const hv1 = makeVertex(host, 'y');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv0, hv1);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(2);
    });

    it('filters all matches of a rule with an empty conclusion layer', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'a');
        makeVertex(rule, 'b');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'x');
        const hv1 = makeVertex(host, 'y');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv0, hv1);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    it('treats a conclusion equality that asserts something new as progress', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'a');
        const rv1 = makeVertex(rule, 'b');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'f', rv0, rv1, 'conclusion');
        rule.newEqualityArtefact([rv0, rv1], 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'x');
        const hv1 = makeVertex(host, 'y');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv1, hv0);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(2);
    });

    it('filters a conclusion equality that is already provable in the host', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'a');
        const rv1 = makeVertex(rule, 'b');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'f', rv0, rv1, 'conclusion');
        rule.newEqualityArtefact([rv0, rv1], 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const hv0 = makeVertex(host, 'x');
        const hv1 = makeVertex(host, 'y');
        makeEdge(host, 'he1', hv0, hv1);
        host.newEqualityArtefact([hv0, hv1], 'root');

        const apps = findFirstOrderRuleApplications(rule, host, { flexible: true });
        expect(apps.length).toBe(1);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    // The conclusion is "edge q : x->y, with q = r". When the host has more than one
    // candidate for q, a verdict taken from whichever candidate the search reached
    // first depends on the host's artefact order: the first candidate may not be
    // provably equal to r, so the match looks like it makes progress even though
    // another candidate does satisfy q = r.
    function buildConclusionEqualityRule(): Drawing {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'x');
        const rv1 = makeVertex(rule, 'y');
        const rEdge = makeEdge(rule, 'r', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        const rq = makeEdge(rule, 'q', rv0, rv1, 'conclusion');
        rule.newEqualityArtefact([rq, rEdge], 'conclusion');
        rule.setIsRule(true);
        return rule;
    }

    function buildParallelEdgeHost(firstLabel: string, secondLabel: string): Drawing {
        const host = makeDrawing();
        const hv0 = makeVertex(host, 'a');
        const hv1 = makeVertex(host, 'b');
        makeEdge(host, firstLabel, hv0, hv1);
        makeEdge(host, secondLabel, hv0, hv1);
        return host;
    }

    it('filters a match whose conclusion equality holds for a later candidate, not the first', () => {
        const rule = buildConclusionEqualityRule();
        // 'f' is drawn first, so it is the first candidate the conclusion search
        // reaches; it is not provably equal to the matched root edge 'e'.
        const host = buildParallelEdgeHost('f', 'e');

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    it('gives the same verdict when the host candidates are drawn in the other order', () => {
        const rule = buildConclusionEqualityRule();
        const host = buildParallelEdgeHost('e', 'f');

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    it('filters a match when the conclusion can be witnessed on the already-matched edge', () => {
        const rule = buildConclusionEqualityRule();
        // The host has a single edge for the conclusion to land on, so the only
        // witness maps q onto the same edge r was matched to. The conclusion equality
        // then holds trivially and applying the rule only adds a duplicate, so the
        // match makes no progress.
        const host = makeDrawing();
        const hv0 = makeVertex(host, 'a');
        const hv1 = makeVertex(host, 'b');
        makeEdge(host, 'f', hv0, hv1);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    it('keeps a match whose conclusion artefact has no candidate in the host at all', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'x');
        const rv1 = makeVertex(rule, 'y');
        const rv2 = makeVertex(rule, 'z');
        makeEdge(rule, 'r', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'q', rv0, rv2, 'conclusion');
        rule.setIsRule(true);

        // The host has no edge from a to c, so no witness for q exists.
        const host = makeDrawing();
        const hv0 = makeVertex(host, 'a');
        const hv1 = makeVertex(host, 'b');
        makeVertex(host, 'c');
        makeEdge(host, 'f', hv0, hv1);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterNoProgressRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(1);
    });
});

describe('pattern ordering follows sort declaration order', () => {
    // The same rule, built with its root artefacts created in opposite orders. Both
    // are valid: an artefact can only be created once its dependencies exist, but
    // unrelated artefacts may be created in any relative order.
    function buildComposableRootRule(order: 'forward' | 'reverse'): Drawing {
        const rule = makeDrawing();
        const mk = (): { rv0: Artefact; rv1: Artefact; rv2: Artefact } => {
            if (order === 'forward') {
                const rv0 = makeVertex(rule, 'rv0');
                const rv1 = makeVertex(rule, 'rv1');
                const rv2 = makeVertex(rule, 'rv2');
                return { rv0, rv1, rv2 };
            }
            const rv2 = makeVertex(rule, 'rv2');
            const rv1 = makeVertex(rule, 'rv1');
            const rv0 = makeVertex(rule, 'rv0');
            return { rv0, rv1, rv2 };
        };
        const { rv0, rv1, rv2 } = mk();
        if (order === 'forward') {
            makeEdge(rule, 're1', rv0, rv1);
            makeEdge(rule, 're2', rv1, rv2);
        } else {
            makeEdge(rule, 're2', rv1, rv2);
            makeEdge(rule, 're1', rv0, rv1);
        }
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 're3', rv0, rv2, 'conclusion');
        rule.setIsRule(true);
        return rule;
    }

    function normaliseApplications(apps: RuleApplication[]): string[] {
        return apps
            .map(app => [...app.matchedArtefacts]
                .map(([ruleArt, hostArt]) => `${ruleArt.data.label}=>${hostArt.data.label}`)
                .sort()
                .join(','))
            .sort();
    }

    it('groups a pattern by sort while keeping the creation order within a sort', () => {
        const rule = buildComposableRootRule('reverse');
        const arts = rule.getArtefacts().filter(a => a.layerId === 'root' && a.sortName !== 'Equality');

        const ordered = orderPatternBySort(arts, sortRankMap(rule.sortStore));

        // Created as re2, re1, rv2, rv1, rv0, so edges would come first if the
        // creation order were kept; vertices are declared before edges.
        expect(ordered.map(a => a.data.label)).toEqual(['rv2', 'rv1', 'rv0', 're2', 're1']);
    });

    it('always places a pattern artefact after the pattern artefacts it depends on', () => {
        for (const order of ['forward', 'reverse'] as const) {
            const rule = buildComposableRootRule(order);
            const arts = rule.getArtefacts().filter(a => a.layerId === 'root' && a.sortName !== 'Equality');
            const ordered = orderPatternBySort(arts, sortRankMap(rule.sortStore));
            const position = new Map(ordered.map((a, i) => [a, i] as const));

            for (const a of ordered) {
                for (const dep of Object.values(a.dependencies)) {
                    expect(position.get(dep)).toBeLessThan(position.get(a)!);
                }
            }
        }
    });

    it('finds the same set of applications whatever order the rule was created in', () => {
        const { host } = buildComposableHost();

        const forward = findFirstOrderRuleApplications(buildComposableRootRule('forward'), host);
        const reverse = findFirstOrderRuleApplications(buildComposableRootRule('reverse'), host);

        expect(forward.length).toBeGreaterThan(0);
        expect(normaliseApplications(reverse)).toEqual(normaliseApplications(forward));
    });

    it('gives the same no-progress filter result whatever order the rule was created in', () => {
        const { host } = buildComposableHost();
        const forwardRule = buildComposableRootRule('forward');
        const reverseRule = buildComposableRootRule('reverse');

        const forwardApps = findFirstOrderRuleApplications(forwardRule, host);
        const reverseApps = findFirstOrderRuleApplications(reverseRule, host);

        const forwardFiltered = filterNoProgressRuleApplications(forwardRule, host, forwardApps);
        const reverseFiltered = filterNoProgressRuleApplications(reverseRule, host, reverseApps);

        expect(normaliseApplications(reverseFiltered)).toEqual(normaliseApplications(forwardFiltered));
    });
});

describe('solves-the-goal filter', () => {
    function buildReversedEdgeRule(): Drawing {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        makeEdge(rule, 're1', rv0, rv1);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'rg', rv1, rv0, 'conclusion');
        rule.setIsRule(true);
        return rule;
    }

    it('keeps the matching whose conclusion makes the child layer (the goal) provable', () => {
        const rule = buildReversedEdgeRule();
        const host = makeDrawing();
        host.addLayer('goal', 'Goal', 'root');
        const hv0 = makeVertex(host, 'hv0');
        const hv1 = makeVertex(host, 'hv1');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'hg', hv1, hv0, 'goal');

        expect(host.checkLayerProvable('goal').provable).toBe(false);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterSolvesGoalRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(1);
    });

    it('filters a matching whose conclusion does not make the child layer provable', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        const rv2 = makeVertex(rule, 'rv2');
        makeEdge(rule, 're1', rv0, rv1);
        makeEdge(rule, 're2', rv1, rv2);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 're3', rv0, rv2, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        host.addLayer('goal', 'Goal', 'root');
        const hv0 = makeVertex(host, 'hv0');
        const hv1 = makeVertex(host, 'hv1');
        const hv2 = makeVertex(host, 'hv2');
        makeEdge(host, 'he1', hv0, hv1);
        const he2 = makeEdge(host, 'he2', hv1, hv2);
        host.newArtefact('category.isMono', { arrow: he2 }, {}, 'goal');

        expect(host.checkLayerProvable('goal').provable).toBe(false);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterSolvesGoalRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(0);
    });

    it('keeps all matchings when the child layer is already provable', () => {
        const rule = buildReversedEdgeRule();
        const host = makeDrawing();
        host.addLayer('goal', 'Goal', 'root');
        const hv0 = makeVertex(host, 'hv0');
        const hv1 = makeVertex(host, 'hv1');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv1, hv0);
        makeEdge(host, 'hg', hv1, hv0, 'goal');

        expect(host.checkLayerProvable('goal').provable).toBe(true);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(2);

        const filtered = filterSolvesGoalRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(2);
    });

    it('keeps a match whose second-order conclusion makes the child layer provable', () => {
        const rule = makeDrawing();
        const rv0 = makeVertex(rule, 'rv0');
        const rv1 = makeVertex(rule, 'rv1');
        const rv2 = makeVertex(rule, 'rv2');
        makeEdge(rule, 're1', rv0, rv1);
        makeEdge(rule, 're2', rv1, rv2);
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 're3', rv0, rv2, 'conclusion');
        rule.addLayer('premise', 'Premise', 'root');
        const pv = rule.newArtefact('category.Vertex', {}, { position: [150, 150], label: 'pv' }, 'premise');
        rule.addLayer('premise-goal', 'Premise Goal', 'premise');
        makeEdge(rule, 'pg', pv, rv1, 'premise-goal');
        rule.setIsRule(true);

        const host = makeDrawing();
        host.addLayer('goal', 'Goal', 'root');
        const hv0 = makeVertex(host, 'hv0');
        const hv1 = makeVertex(host, 'hv1');
        const hv2 = makeVertex(host, 'hv2');
        makeEdge(host, 'he1', hv0, hv1);
        makeEdge(host, 'he2', hv1, hv2);
        makeEdge(host, 'hg', hv0, hv2, 'goal');

        expect(host.checkLayerProvable('goal').provable).toBe(false);

        const apps = findSecondOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);

        const filtered = filterSolvesGoalRuleApplications(rule, host, apps);
        expect(filtered.length).toBe(1);
    });

    it('returns the applications unchanged when the host layout is not root plus a single child', () => {
        const rule = buildReversedEdgeRule();

        const twoChildrenHost = makeDrawing();
        const a = makeVertex(twoChildrenHost, 'a');
        const b = makeVertex(twoChildrenHost, 'b');
        makeEdge(twoChildrenHost, 'he1', a, b);
        twoChildrenHost.addLayer('child1', 'Child 1', 'root');
        twoChildrenHost.addLayer('child2', 'Child 2', 'root');

        const apps = findFirstOrderRuleApplications(rule, twoChildrenHost);
        expect(apps.length).toBe(1);

        expect(filterSolvesGoalRuleApplications(rule, twoChildrenHost, apps)).toBe(apps);
    });
});

describe('label substitution in rule conclusion', () => {
    it('replaces $-prefixed root artefact names with matched host names', () => {
        const rule = makeDrawing();
        const rx = makeVertex(rule, 'x');
        const ry = makeVertex(rule, 'y');
        makeEdge(rule, 'e1', rx, ry, 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, '$x -> $y', rx, ry, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const ha = makeVertex(host, 'a');
        const hb = makeVertex(host, 'b');
        makeEdge(host, 'he1', ha, hb);

        const apps = findFirstOrderRuleApplications(rule, host);
        expect(apps.length).toBe(1);
        applyFirstOrderRule(rule, host, apps[0]);

        const edges = host.getArtefacts().filter(a => a.sortName === 'category.Edge');
        expect(edges.length).toBe(2);
        const conclusionEdge = edges.find(e => e.data.label?.includes('->'));
        expect(conclusionEdge).toBeDefined();
        expect(conclusionEdge!.data.label).toBe('a -> b');
    });

    it('leaves labels without $ references unchanged', () => {
        const rule = makeDrawing();
        const rx = makeVertex(rule, 'x');
        const ry = makeVertex(rule, 'y');
        makeEdge(rule, 'e1', rx, ry, 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, 'compose', rx, ry, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const ha = makeVertex(host, 'a');
        const hb = makeVertex(host, 'b');
        makeEdge(host, 'he1', ha, hb);

        const apps = findFirstOrderRuleApplications(rule, host);
        applyFirstOrderRule(rule, host, apps[0]);

        const edges = host.getArtefacts().filter(a => a.sortName === 'category.Edge');
        expect(edges.length).toBe(2);
        const conclusionEdge = edges.find(e => e.data.label === 'compose');
        expect(conclusionEdge).toBeDefined();
    });

    it('leaves $-references unmatched by any root artefact unchanged', () => {
        const rule = makeDrawing();
        const rx = makeVertex(rule, 'x');
        const ry = makeVertex(rule, 'y');
        makeEdge(rule, 'e1', rx, ry, 'root');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        makeEdge(rule, '$x compose $unknown', rx, ry, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        const ha = makeVertex(host, 'a');
        const hb = makeVertex(host, 'b');
        makeEdge(host, 'he1', ha, hb);

        const apps = findFirstOrderRuleApplications(rule, host);
        applyFirstOrderRule(rule, host, apps[0]);

        const edges = host.getArtefacts().filter(a => a.sortName === 'category.Edge');
        expect(edges.length).toBe(2);
        const conclusionEdge = edges.find(e => e.data.label?.includes('compose'));
        expect(conclusionEdge).toBeDefined();
        expect(conclusionEdge!.data.label).toBe('a compose $unknown');
    });

    it('substitutes labels on non-edge conclusion artefacts too', () => {
        const rule = makeDrawing();
        makeVertex(rule, 'x');
        rule.addLayer('conclusion', 'Conclusion', 'root');
        rule.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'copy of $x' }, 'conclusion');
        rule.setIsRule(true);

        const host = makeDrawing();
        makeVertex(host, 'p');

        const apps = findFirstOrderRuleApplications(rule, host);
        applyFirstOrderRule(rule, host, apps[0]);

        const vertices = host.getArtefacts().filter(a => a.sortName === 'category.Vertex');
        expect(vertices.length).toBe(2);
        const newVertex = vertices.find(v => v.data.label === 'copy of p');
        expect(newVertex).toBeDefined();
    });
});

describe('equality rule classification', () => {
    it('accepts a first-order rule whose child layer holds only equalities', () => {
        expect(isEqualityRule(buildEqualityOnlyRule())).toBe(true);
    });

    it('rejects a first-order rule whose child layer also holds a regular artefact', () => {
        expect(isEqualityRule(buildChildEqRule())).toBe(false);
    });

    it('rejects a first-order rule with an empty child layer', () => {
        expect(isEqualityRule(buildSharedEdgeTrianglesRule())).toBe(false);
    });

    it('rejects a second-order rule', () => {
        expect(isEqualityRule(buildSecondOrderRule())).toBe(false);
    });

    it('rejects a drawing that is not marked as a rule', () => {
        const drawing = makeDrawing();
        const v0 = makeVertex(drawing, 'v0');
        const v1 = makeVertex(drawing, 'v1');
        makeEdge(drawing, 'e1', v0, v1);
        drawing.addLayer('conclusion', 'Conclusion', 'root');
        drawing.newEqualityArtefact([v0, v1], 'conclusion');
        expect(isEqualityRule(drawing)).toBe(false);
    });

    it('applies an equality rule to a host by asserting one equality only', () => {
        const rule = buildEqualityOnlyRule();
        const host = buildComposableHost().host;
        const before = host.getArtefacts().length;

        const apps = findFirstOrderRuleApplications(rule, host);
        const created = applyFirstOrderRule(rule, host, apps[0]);

        expect(created.artefacts).toHaveLength(1);
        expect(created.artefacts[0].sortName).toBe('Equality');
        expect(host.getArtefacts().length).toBe(before + 1);
    });
});

describe('equality rule matching options', () => {
    // A host with a single edge, so a three-vertex pattern only matches when
    // injectivity is off.
    function buildShortHost(): Drawing {
        const host = makeDrawing();
        const v0 = makeVertex(host, 'v0');
        const v1 = makeVertex(host, 'v1');
        makeEdge(host, 'e1', v0, v1);
        return host;
    }

    it('only matches a pattern larger than the host with injectivity off', () => {
        const rule = buildNonInjectiveEqualityRule();
        const host = buildShortHost();

        expect(findFirstOrderRuleApplications(rule, host, { injective: true })).toEqual([]);
        expect(findFirstOrderRuleApplications(rule, host, { injective: false }).length).toBeGreaterThan(0);
    });

    it('asserts a new equality for a match that is only available without injectivity', () => {
        const rule = buildNonInjectiveEqualityRule();
        const host = buildShortHost();

        const apps = findFirstOrderRuleApplications(rule, host, { injective: false });
        // Without injectivity the first match often maps all three pattern
        // vertices onto the same host vertex, which asserts nothing: such a
        // degenerate match is what the no-progress filter is there to drop.
        const created = applyFirstOrderRule(rule, host, filterNoProgressRuleApplications(rule, host, apps)[0]);

        expect(created.artefacts).toHaveLength(1);
        expect(created.artefacts[0].sortName).toBe('Equality');
    });

    it('only matches up to provable equality with flexible matching', () => {
        const rule = buildFlexibleEqualityRule();
        // h1 runs from v0 to v1, h2 from v3 to v2, and v1 is already equal to
        // v3: h2.source is only provably the end of h1, not identical to it.
        const host = makeDrawing();
        const v0 = makeVertex(host, 'v0');
        const v1 = makeVertex(host, 'v1');
        const v2 = makeVertex(host, 'v2');
        const v3 = makeVertex(host, 'v3');
        makeEdge(host, 'h1', v0, v1);
        makeEdge(host, 'h2', v3, v2);
        host.newEqualityArtefact([v1, v3], 'root');

        expect(findFirstOrderRuleApplications(rule, host, { flexible: false })).toEqual([]);
        expect(findFirstOrderRuleApplications(rule, host, { flexible: true }).length).toBeGreaterThan(0);
    });

    it('collapses applications that would assert the same thing under flexible matching', () => {
        const rule = buildEqualityOnlyRule();
        const host = makeDrawing();
        const v0 = makeVertex(host, 'v0');
        const v1 = makeVertex(host, 'v1');
        const v2 = makeVertex(host, 'v2');
        const e1 = makeEdge(host, 'e1', v0, v1);
        makeEdge(host, 'e2', v1, v2);
        // A copy of e1, provably equal to it and hence interchangeable.
        const e1bis = makeEdge(host, 'e1bis', v0, v1);
        host.newEqualityArtefact([e1, e1bis], 'root');

        const strict = findFirstOrderRuleApplications(rule, host, { flexible: false });
        const flexible = findFirstOrderRuleApplications(rule, host, { flexible: true });

        expect(strict.length).toBe(2);
        expect(flexible.length).toBe(1);
    });
});
