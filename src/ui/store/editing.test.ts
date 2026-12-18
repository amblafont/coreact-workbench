import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Artefact, Drawing } from '../../index.svelte.ts';
import { registerDefaultSorts } from '../../test-support/buildDemo';
import { makeEdge, makeVertex } from '../../test-support/helpers';
import {
    sortStore,
    drawingStore,
    getDrawing,
    rocqRecorder,
    ui,
    startPositionPicker,
    stopPositionPicker
} from './state.svelte.ts';
import { closeProofEditor } from './drawings';
import {
    setArtefactLayer,
    resetInteractionState,
    togglePositionPicker,
    isPositionPickerActive,
    isDraftPickerActive,
    applyPickedPosition,
    moveInspectedArtefactTo,
    selectArtefactToInspect,
    removeArtefactNode,
    toggleEqualityExtend,
    equalityChildren,
    onArtefactNodeClick,
    createDraftArtefact,
    startEqualityMerge,
    cancelEqualityMerge,
    toggleEqualityMergeChild,
    setEqualityMergeSurvivor,
    performEqualityMerge,
    equalityMergeValidation,
    startMergeMode,
    selectMergeArtefact,
    performMerge,
    setArtefactDataField,
    setInspectedLabel,
    sortFilterMatches,
    isSortConstructible,
    canCreateDependencyOnTheFly,
    canCreateEqualityDependencyOnTheFly,
    startNestedDependencyDraft,
    cancelDraft,
    startDraftForSort,
    startPathPicking,
    pickDraftDependency
} from './editing';

describe('setArtefactLayer toasts', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        ui.toasts = [];
    });

    afterEach(() => {
        vi.useRealTimers();
        ui.toasts = [];
    });

    it('reports which artefacts were relocated to keep the layers consistent', () => {
        const drawing = getDrawing();
        drawing.addLayer('child', 'Child', 'root');
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'v1' }, 'root');
        const edge = drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e' }, 'root');

        setArtefactLayer(v0, 'child');

        expect(ui.toasts).toHaveLength(1);
        expect(ui.toasts[0].kind).toBe('info');
        expect(ui.toasts[0].message).toContain("'e'");
        expect(ui.toasts[0].message).toContain("'Child'");
        expect(edge.layerId).toBe('child');
    });

    it('does not toast when the move is already consistent', () => {
        const drawing = getDrawing();
        drawing.addLayer('child', 'Child', 'root');
        const v0 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'v1' }, 'root');
        const edge = drawing.newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e' }, 'child');

        setArtefactLayer(edge, 'root');

        expect(ui.toasts).toHaveLength(0);
        expect(edge.layerId).toBe('root');
    });
});

describe('chain dependency picking', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        ui.toasts = [];
        resetInteractionState();
        ui.draftArtefact = null;
        ui.dependencyPickingFor = null;
        ui.pathPickingFor = null;
        ui.pathAccumulator = [];

        sortStore.newSort('category.Path', { left: 'category.Vertex', right: 'category.Vertex' }, {}, () => null, undefined, [], {
            contentSortName: 'category.Edge',
            leftDepKey: 'source',
            rightDepKey: 'target'
        });
        sortStore.newSort('category.PathTriangle', { f: 'category.Path', g: 'category.Path', h: 'category.Path' }, {}, () => null, undefined, [
            'f.left = h.left',
            'f.right = g.left',
            'g.right = h.right'
        ]);
    });

    afterEach(() => {
        sortStore.removeSort('category.PathTriangle');
        sortStore.removeSort('category.Path');
        resetInteractionState();
        ui.toasts = [];
    });

    it('accepts content-sort artefacts when auto-advanced to a chain dependency', () => {
        const drawing = getDrawing();
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'v3' }, 'root');
        const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, label: 'e1' }, 'root');
        const e2 = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { width: 2, label: 'e2' }, 'root');

        startDraftForSort(sortStore.getSort('category.PathTriangle')!);
        // Simulate the bad entry point: single-pick mode (no path mode) on a chain dep.
        ui.dependencyPickingFor = 'f';
        ui.pathPickingFor = null;
        ui.pathAccumulator = [];

        pickDraftDependency(e1);

        expect(ui.pathPickingFor).toBe('f');
        expect(ui.pathAccumulator).toEqual([e1]);
        expect(ui.toasts.some(t => t.message.includes("Expected sort"))).toBe(false);

        pickDraftDependency(e2);
        expect(ui.pathAccumulator).toEqual([e1, e2]);
    });

    it('rejects a non-contiguous element while picking a chain path', () => {
        const drawing = getDrawing();
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'root');
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'v3' }, 'root');
        const x1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 100], label: 'x1' }, 'root');
        const x2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'x2' }, 'root');
        const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, label: 'e1' }, 'root');
        const eBad = drawing.newArtefact('category.Edge', { source: x1, target: x2 }, { width: 2, label: 'eBad' }, 'root');
        const eOk = drawing.newArtefact('category.Edge', { source: v2, target: v3 }, { width: 2, label: 'eOk' }, 'root');

        startDraftForSort(sortStore.getSort('category.PathTriangle')!);
        startPathPicking('f');
        pickDraftDependency(e1);
        expect(ui.pathAccumulator).toEqual([e1]);

        ui.toasts = [];
        pickDraftDependency(eBad);
        expect(ui.pathAccumulator).toEqual([e1]);
        expect(ui.toasts[ui.toasts.length - 1]?.kind).toBe('error');
        expect(String(ui.toasts[ui.toasts.length - 1]?.message)).toContain('does not connect to the previous element');

        pickDraftDependency(eOk);
        expect(ui.pathAccumulator).toEqual([e1, eOk]);
    });

    it('accepts a globally equal endpoint even when the equality is outside the draft layer', () => {
        const drawing = getDrawing();
        drawing.addLayer('otherRoot', 'Other Root', null, '#000000', false);
        const v1 = drawing.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'otherRoot');
        const v2 = drawing.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'v2' }, 'otherRoot');
        const v2Alt = drawing.newArtefact('category.Vertex', {}, { position: [100, 20], label: 'v2Alt' }, 'otherRoot');
        const v3 = drawing.newArtefact('category.Vertex', {}, { position: [200, 0], label: 'v3' }, 'otherRoot');
        drawing.newEqualityArtefact([v2, v2Alt], 'otherRoot');
        const e1 = drawing.newArtefact('category.Edge', { source: v1, target: v2 }, { width: 2, label: 'e1' }, 'otherRoot');
        const e2 = drawing.newArtefact('category.Edge', { source: v2Alt, target: v3 }, { width: 2, label: 'e2' }, 'otherRoot');

        expect(drawing.areEqual(v2, v2Alt, 'root')).toBe(false);
        startDraftForSort(sortStore.getSort('category.PathTriangle')!);
        ui.draftArtefact = { ...ui.draftArtefact!, layerId: 'root' };
        startPathPicking('f');

        pickDraftDependency(e1);
        expect(ui.pathAccumulator).toEqual([e1]);
        pickDraftDependency(e2);
        expect(ui.pathAccumulator).toEqual([e1, e2]);
    });
});

describe('position picker', () => {
    const noop = (_data: any, _context: any): any => null;

    beforeEach(() => {
        registerDefaultSorts(sortStore);
        if (!sortStore.getSort('Anchor')) sortStore.newSort('Anchor', {}, { position: 'position' }, noop);
        if (!sortStore.getSort('Rel')) sortStore.newSort('Rel', { anchor: 'Anchor' }, { position: { type: 'relativePosition', target: 'anchor.position' } }, noop);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        resetInteractionState();
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        resetInteractionState();
        sortStore.removeSort('Rel');
        sortStore.removeSort('Anchor');
    });

    it('bails out when the picked artefact has been removed (bypassing the prune sweep)', () => {
        const a = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        togglePositionPicker(a, 'position');
        expect(isPositionPickerActive(a, 'position')).toBe(true);

        getDrawing().removeArtefact(a);
        expect(getDrawing().getArtefactById(a.id)).toBeUndefined();
        expect(() => applyPickedPosition(5, 5)).not.toThrow();
        expect(ui.positionPicker).toBeNull();
        expect(a.data.position).toEqual([0, 0]);
    });

    it('writes a draft relativePosition offset relative to its dependency', () => {
        const anchor = getDrawing().newArtefact('Anchor', {}, { position: [100, 100] }, 'root');
        ui.draftArtefact = { sortName: 'Rel', dependencies: { anchor }, data: { position: [0, 0] }, layerId: 'root' };
        startPositionPicker({ kind: 'draft', attrName: 'position' });

        applyPickedPosition(110, 120);

        expect(ui.draftArtefact!.data.position).toEqual([10, 20]);
        expect(ui.positionPicker).toBeNull();
    });

    it('writes an absolute position onto a real artefact and clears the picker', () => {
        const a = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        togglePositionPicker(a, 'position');
        expect(isPositionPickerActive(a, 'position')).toBe(true);

        applyPickedPosition(400, 500);

        expect(a.data.position).toEqual([400, 500]);
        expect(ui.positionPicker).toBeNull();
    });

    it('does not treat a draft picker as active on a real artefact sharing its data object', () => {
        const a = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        ui.draftArtefact = { sortName: 'Vertex', dependencies: {}, data: a.data, layerId: 'root' };
        startPositionPicker({ kind: 'draft', attrName: 'position' });

        expect(isDraftPickerActive('position')).toBe(true);
        expect(isPositionPickerActive(a, 'position')).toBe(false);
    });

    it('clears inspection and the picker when the picked artefact is removed as a transitive dependent', () => {
        const v = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');
        const e = getDrawing().newArtefact('category.Edge', { source: v, target: v }, { width: 2, bend: 0, label: 'e' }, 'root');
        selectArtefactToInspect(e);
        togglePositionPicker(e, 'bend');
        expect(ui.inspectedArtefact).toBe(e);

        removeArtefactNode(v);

        expect(getDrawing().getArtefactById(e.id)).toBeUndefined();
        expect(ui.inspectedArtefact).toBeNull();
        expect(ui.positionPicker).toBeNull();
    });

    it('clears inspection and the picker when the picked artefact is removed directly', () => {
        const a = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        selectArtefactToInspect(a);
        togglePositionPicker(a, 'position');
        expect(ui.inspectedArtefact).toBe(a);

        removeArtefactNode(a);

        expect(ui.inspectedArtefact).toBeNull();
        expect(ui.positionPicker).toBeNull();
    });
});

describe('equality extend picking', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        resetInteractionState();
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        resetInteractionState();
    });

    function makeVertices(...labels: string[]): ReturnType<Drawing['newArtefact']>[] {
        return labels.map(label => getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label }, 'root'));
    }

    it('adds a picked artefact as an additional equalized child', () => {
        const [v0, v1, v2] = makeVertices('v0', 'v1', 'v2');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        toggleEqualityExtend(eq);
        expect(ui.equalityExtendTarget).toBe(eq);

        onArtefactNodeClick(v2);

        expect(equalityChildren(eq).map(c => c.data.label)).toEqual(['v0', 'v1', 'v2']);
        expect(ui.equalityExtendTarget).toBe(eq);
    });

    it('dedupes a child already in the equality', () => {
        const [v0, v1, v2] = makeVertices('v0', 'v1', 'v2');
        const eq = getDrawing().newEqualityArtefact([v0, v1, v2], 'root');

        toggleEqualityExtend(eq);
        onArtefactNodeClick(v2);

        expect(equalityChildren(eq)).toHaveLength(3);
        expect(ui.equalityExtendTarget).toBe(eq);
    });

    it('rejects an artefact of a different sort with an error toast', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const e = getDrawing().newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e' }, 'root');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        toggleEqualityExtend(eq);
        onArtefactNodeClick(e);

        expect(ui.toasts.some(t => t.kind === 'error')).toBe(true);
        expect(equalityChildren(eq)).toHaveLength(2);
        expect(ui.equalityExtendTarget).toBe(eq);
    });

    it('merges overlapping equalities on the same layer and keeps the extend target', () => {
        const [v0, v1, v3] = makeVertices('v0', 'v1', 'v3');
        const eqA = getDrawing().newEqualityArtefact([v0, v1], 'root');
        getDrawing().newEqualityArtefact([v3, v1], 'root');

        toggleEqualityExtend(eqA);
        onArtefactNodeClick(v3);

        expect(equalityChildren(eqA).map(c => c.data.label).sort()).toEqual(['v0', 'v1', 'v3']);
        expect(getDrawing().getArtefacts().filter(a => a.sortName === 'Equality')).toHaveLength(1);
        expect(ui.equalityExtendTarget).toBe(eqA);
    });

    it('switches the extend target when another equality row is clicked', () => {
        const [v0, v1, v2, v3] = makeVertices('v0', 'v1', 'v2', 'v3');
        const eqA = getDrawing().newEqualityArtefact([v0, v1], 'root');
        const eqB = getDrawing().newEqualityArtefact([v2, v3], 'root');

        toggleEqualityExtend(eqA);
        onArtefactNodeClick(eqB);

        expect(ui.equalityExtendTarget).toBe(eqB);

        toggleEqualityExtend(eqB);
        expect(ui.equalityExtendTarget).toBeNull();
    });

    it('falls back to inspection once extend picking is off', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');
        const other = makeVertices('other')[0];

        toggleEqualityExtend(eq);
        toggleEqualityExtend(eq);
        expect(ui.equalityExtendTarget).toBeNull();

        onArtefactNodeClick(other);
        expect(ui.inspectedArtefact).toBe(other);
    });

    it('clears the extend target when the equality is removed', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        toggleEqualityExtend(eq);
        removeArtefactNode(eq);

        expect(ui.equalityExtendTarget).toBeNull();
    });

    it('resetInteractionState clears the extend target', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        toggleEqualityExtend(eq);
        expect(ui.equalityExtendTarget).toBe(eq);

        resetInteractionState();
        expect(ui.equalityExtendTarget).toBeNull();
    });

    it('resetInteractionState clears rule and menu hover state', () => {
        const [v0] = makeVertices('v0');
        ui.ruleHoverArtefacts = new Set([v0]);
        ui.menuHoverArtefact = v0;

        resetInteractionState();

        expect(ui.ruleHoverArtefacts).toBeNull();
        expect(ui.menuHoverArtefact).toBeNull();
    });

    it('keeps an equality draft open to pick more than two children until validated', () => {
        const [v0, v1, v2] = makeVertices('v0', 'v1', 'v2');
        ui.draftArtefact = { sortName: 'Equality', dependencies: {}, data: {}, layerId: 'root' };
        ui.dependencyPickingFor = 'Equality';

        onArtefactNodeClick(v0);
        onArtefactNodeClick(v1);

        expect(ui.draftArtefact).not.toBeNull();
        expect(equalityChildren(ui.draftArtefact!)).toHaveLength(2);
        expect(getDrawing().getArtefacts()).toHaveLength(3);

        onArtefactNodeClick(v2);

        expect(ui.draftArtefact).not.toBeNull();
        expect(equalityChildren(ui.draftArtefact!)).toHaveLength(3);

        const created = createDraftArtefact();

        expect(created?.sortName).toBe('Equality');
        expect(equalityChildren(created!)).toHaveLength(3);
        expect(ui.draftArtefact).toBeNull();
        expect(ui.dependencyPickingFor).toBeNull();
    });
});

describe('equality merge', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
        resetInteractionState();
    });

    afterEach(() => {
        resetInteractionState();
        ui.toasts = [];
    });

    function makeVertices(...labels: string[]): ReturnType<Drawing['newArtefact']>[] {
        return labels.map(label => getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label }, 'root'));
    }

    it('opens a selection for two dependencies and merges into the chosen survivor', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        startEqualityMerge(eq);

        expect(ui.equalityMergeTarget).toBe(eq);
        expect(equalityMergeValidation(eq).selected.map(a => a.data.label)).toEqual(['v0', 'v1']);
        expect(ui.equalityMergeSurvivor).toBe(v0.id);
        expect(equalityMergeValidation(eq).error).toBeNull();

        setEqualityMergeSurvivor(v1);
        expect(equalityMergeValidation(eq).survivor).toBe(v1);

        performEqualityMerge();

        expect(getDrawing().getArtefacts()).not.toContain(v0);
        expect(getDrawing().getArtefacts()).toContain(v1);
        expect(v1.data.label).toBe('v0, v1');
        expect(getDrawing().getArtefacts().some(a => a.sortName === 'Equality')).toBe(false);
        expect(ui.equalityMergeTarget).toBeNull();
        expect(ui.inspectedArtefact).toBe(v1);
    });

    it('leaves unchecked dependencies in the equality when merging a subset', () => {
        const [v0, v1, v2] = makeVertices('v0', 'v1', 'v2');
        const eq = getDrawing().newEqualityArtefact([v0, v1, v2], 'root');

        startEqualityMerge(eq);
        toggleEqualityMergeChild(v2);

        expect(equalityMergeValidation(eq).selected.map(a => a.data.label)).toEqual(['v0', 'v1']);
        performEqualityMerge();

        expect(getDrawing().getArtefacts()).not.toContain(v1);
        expect(getDrawing().getArtefacts()).toContain(v2);
        expect(equalityChildren(eq).map(a => a.data.label).sort()).toEqual(['v1, v0', 'v2']);
        expect(ui.inspectedArtefact).toBe(v0);
    });

    it('falls back to the first checked dependency when the survivor is unchecked', () => {
        const [v0, v1, v2] = makeVertices('v0', 'v1', 'v2');
        const eq = getDrawing().newEqualityArtefact([v0, v1, v2], 'root');

        startEqualityMerge(eq);
        expect(ui.equalityMergeSurvivor).toBe(v0.id);

        toggleEqualityMergeChild(v0);

        expect(ui.equalityMergeSelection.has(v0.id)).toBe(false);
        expect(ui.equalityMergeSurvivor).toBe(v1.id);
    });

    it('reports incompatible dependencies instead of merging them', () => {
        const v0 = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v0Alt = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0Alt' }, 'root');
        const v1 = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v1' }, 'root');
        getDrawing().newEqualityArtefact([v0, v0Alt], 'root');
        const e0 = getDrawing().newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e0' }, 'root');
        const e0Alt = getDrawing().newArtefact('category.Edge', { source: v0Alt, target: v1 }, { width: 2, bend: 0, label: 'e0Alt' }, 'root');
        const eq = getDrawing().newEqualityArtefact([e0, e0Alt], 'root');

        startEqualityMerge(eq);

        const validation = equalityMergeValidation(eq);
        expect(validation.error).toContain('dependencies differ');
        expect(validation.incompatible.has(e0Alt.id)).toBe(true);

        performEqualityMerge();

        expect(getDrawing().getArtefacts()).toContain(e0);
        expect(getDrawing().getArtefacts()).toContain(e0Alt);
        expect(ui.toasts[ui.toasts.length - 1]?.kind).toBe('error');
        expect(ui.equalityMergeTarget).toBe(eq);
    });

    it('refuses to merge with fewer than two checked dependencies', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        startEqualityMerge(eq);
        toggleEqualityMergeChild(v1);

        expect(equalityMergeValidation(eq).error).toContain('at least two');
        performEqualityMerge();

        expect(getDrawing().getArtefacts()).toContain(v0);
        expect(getDrawing().getArtefacts()).toContain(v1);
        expect(ui.equalityMergeTarget).toBe(eq);
    });

    it('cancels without changing the drawing', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        startEqualityMerge(eq);
        cancelEqualityMerge();

        expect(ui.equalityMergeTarget).toBeNull();
        expect(ui.equalityMergeSelection.size).toBe(0);
        expect(ui.equalityMergeSurvivor).toBeNull();
        expect(getDrawing().getArtefacts()).toEqual(expect.arrayContaining([v0, v1, eq]));
    });

    it('resetInteractionState clears the equality merge selection', () => {
        const [v0, v1] = makeVertices('v0', 'v1');
        const eq = getDrawing().newEqualityArtefact([v0, v1], 'root');

        startEqualityMerge(eq);
        resetInteractionState();

        expect(ui.equalityMergeTarget).toBeNull();
        expect(ui.equalityMergeSelection.size).toBe(0);
        expect(ui.equalityMergeSurvivor).toBeNull();
    });
});

describe('draft dependency equation constraints', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        ui.toasts = [];
        resetInteractionState();
    });

    afterEach(() => {
        resetInteractionState();
        ui.toasts = [];
    });

    it('rejects an equation-incompatible dependency pick without mutating the draft', () => {
        const d = getDrawing();
        const a = d.newArtefact('category.Vertex', {}, { position: [0, 0], label: 'a' }, 'root');
        const b = d.newArtefact('category.Vertex', {}, { position: [100, 0], label: 'b' }, 'root');
        const c = d.newArtefact('category.Vertex', {}, { position: [100, 100], label: 'c' }, 'root');
        const x = d.newArtefact('category.Vertex', {}, { position: [0, 100], label: 'x' }, 'root');
        const e1 = d.newArtefact('category.Edge', { source: a, target: b }, { width: 2, bend: 0, label: 'e1' }, 'root');
        const e2bad = d.newArtefact('category.Edge', { source: x, target: c }, { width: 2, bend: 0, label: 'e2bad' }, 'root');
        const e2ok = d.newArtefact('category.Edge', { source: b, target: c }, { width: 2, bend: 0, label: 'e2ok' }, 'root');

        const triDef = sortStore.getSort('category.Triangle');
        expect(triDef).toBeTruthy();
        startDraftForSort(triDef!);
        expect(ui.dependencyPickingFor).toBe('1');

        pickDraftDependency(e1);
        expect(ui.draftArtefact?.dependencies['1']).toBe(e1);
        expect(ui.dependencyPickingFor).toBe('2');

        pickDraftDependency(e2bad);
        expect(ui.draftArtefact?.dependencies['2']).toBeUndefined();
        expect(ui.dependencyPickingFor).toBe('2');
        expect(ui.toasts[ui.toasts.length - 1]?.kind).toBe('error');
        expect(String(ui.toasts[ui.toasts.length - 1]?.message)).toContain('1.target = 2.source');

        pickDraftDependency(e2ok);
        expect(ui.draftArtefact?.dependencies['2']).toBe(e2ok);
        expect(ui.dependencyPickingFor).toBe('o');
    });
});

describe('merge recording', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        closeProofEditor();
    });

    afterEach(() => {
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        closeProofEditor();
        if (rocqRecorder.isActive()) {
            rocqRecorder.stop();
        }
    });

    function startRecording(stmt: Drawing): void {
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';
        // These tests exercise the recorder's merge steps, not the Start Proof
        // gate (which requires a first-order statement), so start directly.
        rocqRecorder.start(stmt, 'Statement', sortStore);
        ui.recordingActive = true;
        expect(rocqRecorder.isActive()).toBe(true);
    }

    // A statement with two parallel edges `f` and `g`, related by an equality so
    // that the pair is provably equal and may be merged while recording.
    function buildLabelledStatement(): { stmt: Drawing; first: Artefact; second: Artefact } {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const first = makeEdge(stmt, 'f', a, b);
        const second = makeEdge(stmt, 'g', a, b);
        stmt.newEqualityArtefact([first, second], 'root');
        return { stmt, first, second };
    }

    it('records the automatic rename of the merged artefact', () => {
        const { stmt, first, second } = buildLabelledStatement();
        startRecording(stmt);

        startMergeMode(first);
        selectMergeArtefact(second);
        performMerge();

        // The merge keeps the second artefact and labels it "f, g".
        expect(ui.inspectedArtefact).toBe(second);
        expect(second.data.label).toBe('f, g');

        const { script, trace } = rocqRecorder.stopWithProofTrace();
        expect(script).toContain('rename g into f__g.');
        expect(trace.steps.map(step => step.kind)).toEqual(['merge']);
        expect(trace.steps[0]).toMatchObject({ kind: 'merge', firstId: first.id, secondId: second.id });
    });

    it('refuses to merge non-provably-equal artefacts on a recorded layer while recording', () => {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const first = makeEdge(stmt, 'f', a, b);
        const second = makeEdge(stmt, 'g', a, b);
        startRecording(stmt);

        startMergeMode(first);
        selectMergeArtefact(second);

        // The pair is not provably equal, so the second pick is refused and the
        // merge would be recorded as a rename without any equality to justify it.
        expect(ui.mergeSecondArtefact).toBeNull();
        const toast = ui.toasts[ui.toasts.length - 1];
        expect(toast.kind).toBe('error');
        expect(String(toast.message)).toContain('not provably equal');

        performMerge();
        expect(second.data.label).toBe('g');
        expect(stmt.getArtefacts()).toContain(first);
        expect(rocqRecorder.stop()).not.toContain('rename');
    });

    it('frees the merged artefact name before renaming the survivor into it', () => {
        // Two unlabelled isMonos: the removed one held "isMono_2" and the
        // survivor inherits that name from the export registry, so its rename
        // target is still taken in the proof unless the removed binder moves.
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const e1 = makeEdge(stmt, 'e1', a, b);
        const first = stmt.newArtefact('category.isMono', { arrow: e1 }, {}, 'root');
        const second = stmt.newArtefact('category.isMono', { arrow: e1 }, {}, 'root');
        stmt.newEqualityArtefact([first, second], 'root');
        startRecording(stmt);

        startMergeMode(first);
        selectMergeArtefact(second);
        performMerge();

        const script = rocqRecorder.stop();
        const aside = script.indexOf('rename isMono_2 into Hmerged.');
        const survivor = script.indexOf('rename isMono_3 into isMono_2.');
        expect(aside).toBeGreaterThan(-1);
        expect(survivor).toBeGreaterThan(aside);
    });

    it('records the renames of the artefacts the merge renames as a side effect', () => {
        // Three unlabelled isMonos over one edge: dropping the first shifts the
        // export names of the other two down, so both have to follow in the
        // recorded script.
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const e1 = makeEdge(stmt, 'e1', a, b);
        const first = stmt.newArtefact('category.isMono', { arrow: e1 }, {}, 'root');
        const second = stmt.newArtefact('category.isMono', { arrow: e1 }, {}, 'root');
        stmt.newArtefact('category.isMono', { arrow: e1 }, {}, 'root');
        stmt.newEqualityArtefact([first, second], 'root');
        startRecording(stmt);

        startMergeMode(first);
        selectMergeArtefact(second);
        performMerge();

        const script = rocqRecorder.stop();
        expect(script.indexOf('rename isMono_2 into Hmerged.')).toBeGreaterThan(-1);
        expect(script.indexOf('rename isMono_3 into isMono_2.')).toBeGreaterThan(
            script.indexOf('rename isMono_2 into Hmerged.'));
        expect(script.indexOf('rename isMono_4 into isMono_3.')).toBeGreaterThan(
            script.indexOf('rename isMono_3 into isMono_2.'));
    });

    it('records nothing when the merge happens outside a recorded layer', () => {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const edge = makeEdge(stmt, 'e', a, b);
        stmt.addLayer('premise', 'Premise', 'root');
        stmt.addLayer('premise-child', 'Premise Child', 'premise');
        const first = makeEdge(stmt, 'p1', a, b, 'premise');
        const second = makeEdge(stmt, 'p2', a, b, 'premise');
        startRecording(stmt);

        startMergeMode(first);
        selectMergeArtefact(second);
        performMerge();

        // A premise layer is inlined as an `assert`, so its artefacts have no
        // binder to rename and the script stays untouched.
        const script = rocqRecorder.stop();
        expect(script).not.toContain('rename');
        expect(ui.inspectedArtefact).toBe(second);
        expect(edge.data.label).toBe('e');
    });

    it('records one merge step per dependency merged from an equality', () => {
        const stmt = getDrawing();
        const a = makeVertex(stmt, 'a');
        const b = makeVertex(stmt, 'b');
        const first = makeEdge(stmt, 'f', a, b);
        const second = makeEdge(stmt, 'g', a, b);
        const survivor = makeEdge(stmt, 'h', a, b);
        const eq = stmt.newEqualityArtefact([first, second, survivor], 'root');
        startRecording(stmt);

        startEqualityMerge(eq);
        setEqualityMergeSurvivor(survivor);
        performEqualityMerge();

        expect(ui.toasts).toEqual([]);
        expect(stmt.getArtefacts()).toContain(survivor);
        expect(stmt.getArtefacts()).not.toContain(first);
        expect(stmt.getArtefacts()).not.toContain(second);

        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.map(step => step.kind)).toEqual(['merge', 'merge']);
        expect(trace.steps[0]).toMatchObject({ kind: 'merge', firstId: first.id, secondId: survivor.id });
        expect(trace.steps[1]).toMatchObject({ kind: 'merge', firstId: second.id, secondId: survivor.id });
    });

    it('records nothing when no recording is running', () => {
        const { stmt, first, second } = buildLabelledStatement();
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';
        expect(rocqRecorder.isActive()).toBe(false);

        startMergeMode(first);
        selectMergeArtefact(second);
        expect(() => performMerge()).not.toThrow();

        expect(ui.inspectedArtefact).toBe(second);
        expect(second.data.label).toBe('f, g');
    });
});

describe('data change recording', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        vi.stubGlobal('confirm', () => true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        ui.activeDrawingName = null;
        ui.recordingActive = false;
        ui.toasts = [];
        stopPositionPicker();
        if (rocqRecorder.isActive()) {
            rocqRecorder.stop();
        }
    });

    function startRecording(): {
        stmt: Drawing;
        first: Artefact;
        second: Artefact;
        edge: Artefact;
        conclusion: Artefact;
    } {
        const stmt = getDrawing();
        const first = makeVertex(stmt, 'a');
        const second = makeVertex(stmt, 'b');
        const edge = makeEdge(stmt, 'g', first, second);
        stmt.addLayer('conc', 'Conclusion', 'root');
        const conclusion = makeEdge(stmt, 'c', first, second, 'conc');
        drawingStore.addDrawing('Statement', stmt, 'category');
        ui.activeDrawingName = 'Statement';
        rocqRecorder.start(stmt, 'Statement', sortStore);
        ui.recordingActive = true;
        return { stmt, first, second, edge, conclusion };
    }

    it('batches field edits and canvas position picks between proof steps', () => {
        const { first, second, edge } = startRecording();

        setArtefactDataField(first, 'position', [10, 20]);
        setArtefactDataField(first, 'position', [30, 40]);
        setArtefactDataField(edge, 'bend', 25);
        startPositionPicker({ kind: 'artefact', id: second.id, attrName: 'position' });
        applyPickedPosition(100, 200);
        rocqRecorder.recordRename('before', 'after', 'Statement');

        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.map(step => step.kind)).toEqual(['dataChange']);
        const dataStep = trace.steps[0];
        if (dataStep.kind !== 'dataChange') throw new Error('Expected a dataChange step.');
        expect(dataStep.changes[first.id]).toMatchObject({ position: [30, 40] });
        expect(dataStep.changes[edge.id]).toMatchObject({ bend: 25 });
        expect(dataStep.changes[second.id]).toMatchObject({ position: [100, 200] });
    });

    it('records root label edits as data changes with a derived rename', () => {
        const { first } = startRecording();

        setInspectedLabel(first, 'alpha');

        const { script, trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.map(step => step.kind)).toEqual(['dataChange']);
        const dataStep = trace.steps[0];
        if (dataStep.kind !== 'dataChange') throw new Error('Expected a dataChange step.');
        expect(dataStep.changes[first.id]).toMatchObject({ label: 'alpha' });
        expect(script).toContain('rename ');
    });

    it('coalesces repeated root label edits into one data change and one rename', () => {
        const { first } = startRecording();

        setInspectedLabel(first, 'alpha');
        setInspectedLabel(first, 'beta');

        const { script, trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.map(step => step.kind)).toEqual(['dataChange']);
        const dataStep = trace.steps[0];
        if (dataStep.kind !== 'dataChange') throw new Error('Expected a dataChange step.');
        expect(dataStep.changes[first.id]).toMatchObject({ label: 'beta' });
        expect(script.match(/rename /g)).toHaveLength(1);
        expect(script).toContain('into beta.');
    });

    it('records non-root label edits as data changes', () => {
        const { conclusion } = startRecording();

        setInspectedLabel(conclusion, 'gamma');
        rocqRecorder.recordRename('before', 'after', 'Statement');

        const { trace } = rocqRecorder.stopWithProofTrace();
        expect(trace.steps.map(step => step.kind)).toEqual(['dataChange']);
        const dataStep = trace.steps[0];
        if (dataStep.kind !== 'dataChange') throw new Error('Expected a dataChange step.');
        expect(dataStep.changes[conclusion.id]).toMatchObject({ label: 'gamma' });
    });
});

describe('sort filter matching', () => {
    it('treats empty as used sorts only, "*" as all, and matches substrings case-insensitively', () => {
        expect(sortFilterMatches('Vertex', '', true)).toBe(true);
        expect(sortFilterMatches('Vertex', '', false)).toBe(false);
        expect(sortFilterMatches('Vertex', '   ', false)).toBe(false);
        expect(sortFilterMatches('Vertex', '   ', true)).toBe(true);
        expect(sortFilterMatches('Vertex', '*', false)).toBe(true);
        expect(sortFilterMatches('Vertex', '  *  ', false)).toBe(true);
        expect(sortFilterMatches('Pullback', 'back', false)).toBe(true);
        expect(sortFilterMatches('Pullback', 'BACK', false)).toBe(true);
        expect(sortFilterMatches('Pullback', 'nope', true)).toBe(false);
        expect(sortFilterMatches('Equality', 'nope', false)).toBe(true);
    });
});

describe('constructible sorts', () => {
    it('requires an artefact of each dependency sort', () => {
        registerDefaultSorts(sortStore);
        const vertex = sortStore.getSort('category.Vertex')!;
        const edge = sortStore.getSort('category.Edge')!;
        const triangle = sortStore.getSort('category.Triangle')!;

        expect(isSortConstructible(vertex, new Set())).toBe(true);
        expect(isSortConstructible(edge, new Set())).toBe(false);
        // One vertex satisfies both Edge dependencies (source and target).
        expect(isSortConstructible(edge, new Set(['category.Vertex']))).toBe(true);
        expect(isSortConstructible(triangle, new Set(['category.Vertex']))).toBe(false);
        expect(isSortConstructible(triangle, new Set(['category.Edge']))).toBe(true);
    });

    it('treats a chain sort as constructible when its extremal sort is present', () => {
        registerDefaultSorts(sortStore);
        const chainName = 'category.ChainPathTest';
        if (!sortStore.getSort(chainName)) {
            sortStore.newSort(chainName, { left: 'category.Vertex', right: 'category.Vertex' }, {}, () => null, undefined, [], {
                contentSortName: 'category.Edge',
                leftDepKey: 'source',
                rightDepKey: 'target'
            });
        }
        const path = sortStore.getSort(chainName)!;

        expect(isSortConstructible(path, new Set())).toBe(false);
        // A chain draft depends on left/right (extremal), not on existing content artefacts.
        expect(isSortConstructible(path, new Set(['category.Vertex']))).toBe(true);
        expect(isSortConstructible(path, new Set(['category.Edge']))).toBe(false);
    });
});

describe('create dependency on the fly', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        resetInteractionState();
        ui.toasts = [];
    });

    afterEach(() => {
        resetInteractionState();
        ui.toasts = [];
    });

    it('determines whether a dependency can be created on the fly', () => {
        const edgeSort = sortStore.getSort('category.Edge')!;
        startDraftForSort(edgeSort);
        const draft = ui.draftArtefact!;

        expect(canCreateDependencyOnTheFly(draft, 'source')).toBe(true);
        expect(canCreateDependencyOnTheFly(draft, 'target')).toBe(true);
        expect(canCreateDependencyOnTheFly(draft, 'nonexistent')).toBe(false);

        // Not allowed in duplicate mode
        const v = makeVertex(getDrawing(), 'v');
        const edge = makeEdge(getDrawing(), 'e', v, v);
        ui.draftArtefact = { ...draft, duplicateOf: edge };
        expect(canCreateDependencyOnTheFly(ui.draftArtefact, 'source')).toBe(false);
    });

    it('determines whether an equality dependency can be created on the fly', () => {
        const eqSort = sortStore.getSort('Equality')!;
        startDraftForSort(eqSort);
        const draft = ui.draftArtefact!;

        // No child yet -> sort is unknown
        expect(canCreateEqualityDependencyOnTheFly(draft)).toBe(false);

        // Add first vertex
        const v0 = makeVertex(getDrawing(), 'v0');
        ui.draftArtefact = { ...draft, dependencies: { '0': v0 } };
        expect(canCreateEqualityDependencyOnTheFly(ui.draftArtefact)).toBe(true);
    });

    it('creates a dependency on the fly and attaches it to the parent draft', () => {
        const edgeSort = sortStore.getSort('category.Edge')!;
        startDraftForSort(edgeSort);
        expect(ui.draftStack).toHaveLength(0);
        expect(ui.dependencyPickingFor).toBe('source');

        // Start nested draft for 'source' (Vertex)
        startNestedDependencyDraft({ kind: 'dependency', depKey: 'source' });
        expect(ui.draftStack).toHaveLength(1);
        expect(ui.draftStack[0].parentDraft.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.sortName).toBe('category.Vertex');
        expect(ui.positionPicker?.attrName).toBe('position');

        // Create the vertex
        const createdVertex = createDraftArtefact();
        expect(createdVertex).not.toBeNull();
        expect(createdVertex?.sortName).toBe('category.Vertex');

        // Stack should be popped, parent restored with source filled
        expect(ui.draftStack).toHaveLength(0);
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.dependencies['source']).toBe(createdVertex);
        // Automatically advanced to the next unfilled dependency
        expect(ui.dependencyPickingFor).toBe('target');
    });

    it('cancels nested dependency draft and restores parent draft unchanged', () => {
        const edgeSort = sortStore.getSort('category.Edge')!;
        startDraftForSort(edgeSort);

        startNestedDependencyDraft({ kind: 'dependency', depKey: 'source' });
        expect(ui.draftStack).toHaveLength(1);
        expect(ui.draftArtefact?.sortName).toBe('category.Vertex');

        cancelDraft();
        expect(ui.draftStack).toHaveLength(0);
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.dependencies['source']).toBeUndefined();
        expect(ui.dependencyPickingFor).toBe('source');
    });

    it('supports multi-level nested dependency drafts', () => {
        const triangleSort = sortStore.getSort('category.Triangle')!;
        startDraftForSort(triangleSort);
        expect(ui.draftArtefact?.sortName).toBe('category.Triangle');

        // Level 1: Triangle -> Edge (first edge dependency)
        const firstDepKey = Object.keys(triangleSort.dependencies)[0];
        startNestedDependencyDraft({ kind: 'dependency', depKey: firstDepKey });
        expect(ui.draftStack).toHaveLength(1);
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');

        // Level 2: Edge -> Vertex (source)
        startNestedDependencyDraft({ kind: 'dependency', depKey: 'source' });
        expect(ui.draftStack).toHaveLength(2);
        expect(ui.draftArtefact?.sortName).toBe('category.Vertex');

        // Create Vertex
        const vSrc = createDraftArtefact();
        expect(vSrc).not.toBeNull();
        expect(ui.draftStack).toHaveLength(1);
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.dependencies['source']).toBe(vSrc);
        expect(ui.dependencyPickingFor).toBe('target');

        // Edge -> Vertex (target)
        startNestedDependencyDraft({ kind: 'dependency', depKey: 'target' });
        expect(ui.draftStack).toHaveLength(2);
        const vTgt = createDraftArtefact();
        expect(vTgt).not.toBeNull();

        expect(ui.draftStack).toHaveLength(1);
        expect(ui.draftArtefact?.sortName).toBe('category.Edge');
        expect(ui.draftArtefact?.dependencies['target']).toBe(vTgt);

        // Validate Edge -> should pop to Triangle
        const edge = createDraftArtefact();
        expect(edge).not.toBeNull();
        expect(ui.draftStack).toHaveLength(0);
        expect(ui.draftArtefact?.sortName).toBe('category.Triangle');
        expect(ui.draftArtefact?.dependencies[firstDepKey]).toBe(edge);
    });

    it('creates an equality dependency on the fly', () => {
        const v0 = makeVertex(getDrawing(), 'v0');
        const eqSort = sortStore.getSort('Equality')!;
        startDraftForSort(eqSort);

        // Pick the first vertex into Equality
        ui.draftArtefact = { ...ui.draftArtefact!, dependencies: { '0': v0 } };

        expect(canCreateEqualityDependencyOnTheFly(ui.draftArtefact)).toBe(true);
        startNestedDependencyDraft({ kind: 'equality' });
        expect(ui.draftStack).toHaveLength(1);
        expect(ui.draftArtefact?.sortName).toBe('category.Vertex');

        const v1 = createDraftArtefact();
        expect(v1).not.toBeNull();

        expect(ui.draftStack).toHaveLength(0);
        expect(ui.draftArtefact?.sortName).toBe('Equality');
        expect(equalityChildren(ui.draftArtefact!)).toHaveLength(2);
        expect(equalityChildren(ui.draftArtefact!)[1]).toBe(v1);
        expect(ui.dependencyPickingFor).toBe('Equality');
    });

    it('clears nested stack when starting a new draft from the menu', () => {
        const edgeSort = sortStore.getSort('category.Edge')!;
        startDraftForSort(edgeSort);
        startNestedDependencyDraft({ kind: 'dependency', depKey: 'source' });
        expect(ui.draftStack).toHaveLength(1);

        const vertexSort = sortStore.getSort('category.Vertex')!;
        startDraftForSort(vertexSort);
        expect(ui.draftStack).toHaveLength(0);
        expect(ui.draftArtefact?.sortName).toBe('category.Vertex');
    });
});

describe('moveInspectedArtefactTo', () => {
    beforeEach(() => {
        registerDefaultSorts(sortStore);
        getDrawing().clear(true);
        drawingStore.clear();
        ui.activeDrawingName = null;
        ui.toasts = [];
        resetInteractionState();
        sortStore.newSort('TwoPos', {}, { p1: 'position', p2: 'position' }, () => null);
    });

    afterEach(() => {
        resetInteractionState();
        sortStore.removeSort('TwoPos');
        ui.toasts = [];
    });

    it('moves a selected single-position artefact to the given coordinates', () => {
        const v = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');
        selectArtefactToInspect(v);

        const moved = moveInspectedArtefactTo(123, 456);

        expect(moved).toBe(true);
        expect(v.data.position).toEqual([123, 456]);
    });

    it('returns false when there is no selection', () => {
        const v = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');

        const moved = moveInspectedArtefactTo(10, 20);

        expect(moved).toBe(false);
        expect(v.data.position).toEqual([0, 0]);
    });

    it('returns false for a selected artefact whose sort has no position field', () => {
        const v0 = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v0' }, 'root');
        const v1 = getDrawing().newArtefact('category.Vertex', {}, { position: [10, 0], label: 'v1' }, 'root');
        const e = getDrawing().newArtefact('category.Edge', { source: v0, target: v1 }, { width: 2, bend: 0, label: 'e' }, 'root');
        selectArtefactToInspect(e);

        const moved = moveInspectedArtefactTo(10, 20);

        expect(moved).toBe(false);
        expect(e.data.bend).toBe(0);
    });

    it('returns false for a selected artefact with two position fields', () => {
        const a = getDrawing().newArtefact('TwoPos', {}, { p1: [0, 0], p2: [1, 1] }, 'root');
        selectArtefactToInspect(a);

        const moved = moveInspectedArtefactTo(10, 20);

        expect(moved).toBe(false);
        expect(a.data.p1).toEqual([0, 0]);
        expect(a.data.p2).toEqual([1, 1]);
    });

    it('returns false when the inspected artefact was removed from the drawing', () => {
        const v = getDrawing().newArtefact('category.Vertex', {}, { position: [0, 0], label: 'v' }, 'root');
        selectArtefactToInspect(v);
        getDrawing().removeArtefact(v);

        const moved = moveInspectedArtefactTo(10, 20);

        expect(moved).toBe(false);
    });
});
