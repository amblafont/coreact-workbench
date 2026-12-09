export {
    getAttributeType, getSliderMeta, getRelativePositionMeta, parseSortEquations,
    remapSortName, withSliderDefaults, SortStore, sortRankMap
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
    Drawing, checkRuleStructure
} from './core/drawing.svelte.ts';

export {
    DrawingStore
} from './core/drawingStore';
export type {
    LayerData, ArtefactData, SavedDrawing,
    DrawingStoreSnapshotEntry, DrawingStoreEntry
} from './core/drawingStore';

export {
    substructureSortName,
    substructureRuleName,
    parseSubstructureSortName,
    parseCanonicalSortName,
    formatSortNameForStructure,
    formatRuleNameForStructure,
    normalizeStructureDefinition,
    computeStructureAvailability,
    materializeStructures,
    getAllSubstructureRuleInstances,
    instantiateRuleInstance,
    buildStructureCatalog
} from './core/structures';
export type {
    StructureDefinition,
    StructureSubstructures,
    StructureSubstructureDecl,
    StructureSortDecl,
    RuleInstanceRef,
    StructureAvailability,
    StructureCatalog,
    CatalogDrawingItem,
    SubstructureCatalogNode
} from './core/structures';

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
