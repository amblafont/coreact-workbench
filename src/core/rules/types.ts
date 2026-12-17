import type { Artefact } from '../artefact.svelte.ts';
import type { ChainPath } from '../chainPaths';
import type { Drawing } from '../drawing.svelte.ts';

export interface RuleApplication {
    matchedArtefacts: Map<Artefact, Artefact>;
    hostArtefacts: Set<Artefact>;
    matchedChains?: Map<Artefact, ChainPath>;
}

export interface MatchOptions {
    /**
     * When true (default), two different artefacts of the rule cannot be
     * matched to the same host artefact. When false, distinct pattern
     * artefacts may be matched to the very same host artefact.
     */
    injective?: boolean;
    /**
     * When true, the match is allowed to be bigger than the rule root layer:
     * dependencies of a candidate may be provably equal to (rather than
     * identical with) the already-matched images, and applications whose
     * images are provably equal are collapsed. Default false.
     */
    flexible?: boolean;
    /**
     * Host artefacts every returned application must involve, i.e. that must
     * be one of its matched images or a dependency of one. Object identity is
     * used, not provable equality. Default: no restriction.
     */
    mustInvolve?: readonly Artefact[];
}

export interface DerivedRule {
    name: string;
    drawing: Drawing;
    created?: Map<Artefact, Artefact>;
}

export interface SecondOrderRuleNames {
    hostName: string;
    ruleName: string;
}

export interface SecondOrderRuleApplicationResult {
    hostArtefacts: Artefact[];
    hostCreated: Map<Artefact, Artefact>;
    derivedRules: DerivedRule[];
}
