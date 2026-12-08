export {
    getAttributeType, getSliderMeta, getRelativePositionMeta, parseSortEquations,
    normalizeSortRemap, remapSortName, withSliderDefaults, SortStore, sortRankMap
} from './core/sorts';
export type {
    SliderAttribute, RelativePositionAttribute, AttributeType,
    SortSource, SortEquation, SortDefinition
} from './core/sorts';

export {
    Layer, Artefact, EqualityArtefact, resolveDependencyPath, processWhenReady
} from './core/artefact.svelte.ts';
export type { DataAttributeValue, ReverseDependencyInfo } from './core/artefact.svelte.ts';

export {
    Drawing, checkRuleStructure, reversibleNonConclusionSortNames
} from './core/drawing.svelte.ts';

export {
    DrawingStore, structureRuleRefKey, ruleCopyName, normalizeStructureRuleRef
} from './core/drawingStore';
export type {
    LayerData, ArtefactData, SavedDrawing, StructureRuleCopy, StructureRuleRef,
    RuleInstanceRef, StructureDefinition, DrawingStoreSnapshotEntry, DrawingStoreEntry
} from './core/drawingStore';

export {
    orderPatternBySort,
    findRuleApplications, findFirstOrderRuleApplications, findSecondOrderRuleApplications,
    filterRedundantRuleApplications, filterNoProgressRuleApplications, filterSolvesGoalRuleApplications,
    getFirstOrderStatementChildLayer, isEqualityRule, computeProved,
    applyRuleConclusion, applyFirstOrderRule, applySecondOrderRule,
    reverseRuleEntryName, reversiblePremiseLayerNames, generateFirstOrderReverseRules
} from './core/rules';
export type {
    RuleApplication, MatchOptions, DerivedRule, SecondOrderRuleNames,
    SecondOrderRuleApplicationResult, ReverseRule
} from './core/rules';
