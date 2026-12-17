export {
    findNextUnfilledDependency,
    setDraftDataField,
    setDraftLayer,
    cancelDraft,
    isPositionPickerActive,
    isDraftPickerActive,
    togglePositionPicker,
    toggleDraftPicker,
    selectedDuplicateDependants,
    setDuplicateDependantSelected,
    includeTransitiveDuplicateDependants,
    createDraftArtefact,
    isDraftComplete,
    isDuplicateEligible,
    canCreateDependencyOnTheFly,
    canCreateEqualityDependencyOnTheFly,
    startNestedDependencyDraft,
    clearDraftStack,
    beginDraft,
    makeInitialDraftData
} from './draft.ts';

export {
    startMergeMode,
    cancelMergeMode,
    selectMergeArtefact,
    isRecordedMerge,
    canMergeArtefacts,
    performMerge,
    equalityMergeValidation,
    startEqualityMerge,
    cancelEqualityMerge,
    toggleEqualityMergeChild,
    setEqualityMergeSurvivor,
    performEqualityMerge,
    mergeBaseOpacityFor,
    isProvablyEqualCandidate
} from './merge.ts';
export type { EqualityMergeValidation } from './merge.ts';

export {
    getSinglePositionAttr,
    getArtefactLabel,
    equalityChildren,
    sortFilterMatches,
    isSortConstructible
} from './helpers.ts';

export {
    applyPickedPosition,
    moveInspectedArtefactTo,
    startDraftForSort,
    startDuplicateArtefact,
    duplicateArtefactNode,
    finalizeDraftIfComplete,
    pickDraftDependency,
    startPathPicking,
    clearPathPicking,
    cancelPathPicking,
    commitPathPicking,
    clearDraftDependency,
    resetInteractionState,
    onArtefactNodeClick,
    onArtefactHover,
    toggleRuleFilterPicking
} from './interactions.ts';

export {
    selectArtefactToInspect,
    setArtefactDataField,
    setInspectedLabel,
    setArtefactLayer,
    toggleEqualityExtend,
    pickEqualityDependency,
    removeArtefactNode,
    canMoveArtefactUp,
    canMoveArtefactDown,
    moveArtefactUp,
    moveArtefactDown
} from './artefact.ts';

export {
    addRootLayer,
    addChildLayer,
    renameLayer,
    deleteLayer,
    duplicateLayer,
    toggleLayerVisibility,
    toggleArtefactVisibility,
    setArtefactsVisibility,
    toggleLayerFocus,
    setLayerColor,
    toggleLayerColorEnabled
} from './layers.ts';

export {
    isRuleFilterableArtefact,
    selectedRuleFilterArtefacts,
    toggleRuleFilterArtefact,
    removeRuleFilterArtefact,
    clearRuleFilterArtefacts
} from './ruleFilter.ts';
