import type { D3Context } from '../types';
import { SvelteMap } from 'svelte/reactivity';
import type { ProofTrace } from '../proof_trace';
import type { SortStore } from './sorts';
import {
    Layer, Artefact, EqualityArtefact
} from './artefact.svelte.ts';
import type { ReverseDependencyInfo } from './artefact.svelte.ts';
import { generateReverseRules } from './rules/reverse';
import { checkLayerProvable } from './drawing/provability';
import {
    validateSortEquations,
    validateDrawingEquations,
    validateEqualityDependencies
} from './drawing/validation';
import {
    getDirectDependants,
    getTransitiveDependants,
    buildReverseDependencyInfo
} from './drawing/dependencies';
import { draw } from './drawing/render';
import * as layers from './drawing/layers';
import * as equality from './drawing/equality';
import * as mutation from './drawing/mutation';

import { checkRuleStructure } from './drawing/ruleStructure';
export { checkRuleStructure };

export class Drawing {
    public sortStore: SortStore;
    private artefacts = $state<Artefact[]>([]);
    private layers = new SvelteMap<string, Layer>();
    private focusedLayerId = $state<string | null>(null);
    private ruleFlag = $state(false);
    private reversibleFlag = $state(false);
    private axiomFlag = $state(false);
    private rocqProofStr = $state<string | null>(null);
    private proofTraceStr = $state<ProofTrace | null>(null);
    private nextArtefactId: number = 1;
    private nextLayerId: number = 1;

    constructor(sortStore: SortStore) {
        this.sortStore = sortStore;
        this.addLayer("root", "Root Layer", null, "#3498db", false);
    }

    public get isRule(): boolean {
        return this.ruleFlag;
    }

    public setIsRule(isRule: boolean): void {
        if (isRule) {
            const check = this.checkRuleConditions();
            if (!check.isRule) {
                throw new Error(`Consistency Check Failed: Drawing cannot be marked as a rule: ${check.reason}`);
            }
        } else {
            // Reversibility and axiom status only make sense for a rule: dropping
            // the rule marking drops them too, so the flags can never outlive it.
            this.reversibleFlag = false;
            this.axiomFlag = false;
        }
        this.ruleFlag = isRule;
    }

    /**
     * Whether this second-order rule's reverse rules (see
     * `generateFirstOrderReverseRules`) may be applied implicitly, without
     * being generated and stored as their own drawings.
     */
    public get isReversible(): boolean {
        return this.reversibleFlag;
    }

    public setIsReversible(isReversible: boolean): void {
        if (isReversible) {
            if (!this.ruleFlag) {
                throw new Error("Consistency Check Failed: Drawing cannot be marked reversible: it is not marked as a rule.");
            }
            // Throws with a precise reason when the rule cannot produce a
            // reverse rule for each of its premise layers.
            generateReverseRules(this, sortStore => new Drawing(sortStore));
            // A reversible rule is a definition; definitions and axioms are mutually exclusive.
            this.axiomFlag = false;
        }
        this.reversibleFlag = isReversible;
    }

    public get isAxiom(): boolean {
        return this.axiomFlag;
    }

    public setIsAxiom(isAxiom: boolean): void {
        if (isAxiom) {
            if (!this.ruleFlag) {
                const check = this.checkRuleConditions();
                if (!check.isRule) {
                    throw new Error(`Consistency Check Failed: Drawing cannot be marked as an axiom: ${check.reason}`);
                }
                this.ruleFlag = true;
            }
            // An axiom cannot simultaneously be a reversible rule definition.
            this.reversibleFlag = false;
        }
        this.axiomFlag = isAxiom;
    }

    public get rocqProof(): string | null {
        return this.rocqProofStr;
    }

    public setRocqProof(proof: string | null): void {
        this.rocqProofStr = proof;
    }

    public get proofTrace(): ProofTrace | null {
        return this.proofTraceStr;
    }

    public setProofTrace(trace: ProofTrace | null): void {
        this.proofTraceStr = trace;
    }

    public checkRuleConditions(): { isRule: boolean; reason?: string } {
        return checkRuleStructure(Array.from(this.layers.values()));
    }

    public checkLayerProvable(layerId: string): { provable: boolean; reason?: string; match?: Map<Artefact, Artefact> } {
        return checkLayerProvable(this, layerId);
    }

    public addLayer(
        id: string,
        name: string,
        parentId: string | null = null,
        color: string = "#3498db",
        colorEnabled: boolean = false,
        visible: boolean = true
    ): Layer {
        return layers.addLayer(this, id, name, parentId, color, colorEnabled, visible);
    }

    public isLayerVisible(layerId: string): boolean {
        return layers.isLayerVisible(this, layerId);
    }

    public getLayer(id: string): Layer | undefined {
        return layers.getLayer(this, id);
    }

    public getAllLayers(): Layer[] {
        return layers.getAllLayers(this);
    }

    public getFocusedLayerId(): string | null {
        return this.focusedLayerId;
    }

    public setFocusedLayer(id: string | null): void {
        layers.setFocusedLayer(this, id);
    }

    /** @internal Setter used by the layer helpers after validation. */
    public setFocusedLayerId(id: string | null): void {
        this.focusedLayerId = id;
    }

    public getAncestors(layerId: string): Set<string> {
        return layers.getAncestors(this, layerId);
    }

    public getLayerDepth(layerId: string): number {
        return layers.getLayerDepth(this, layerId);
    }

    public getBestLayerForDependencies(depLayerIds: string[]): string | null {
        return layers.getBestLayerForDependencies(this, depLayerIds);
    }

    public getDescendants(layerId: string): Set<string> {
        return layers.getDescendants(this, layerId);
    }

    public removeLayer(layerId: string): void {
        layers.removeLayer(this, layerId);
    }

    public duplicateLayerSubtree(layerId: string, name?: string): Layer {
        return layers.duplicateLayerSubtree(this, layerId, name);
    }

    public setArtefactLayer(artefact: Artefact, targetLayerId: string): Artefact[] {
        return layers.setArtefactLayer(this, artefact, targetLayerId);
    }

    public getLayersTopological(): Layer[] {
        return layers.getLayersTopological(this);
    }

    public areEqual(a: Artefact, b: Artefact, layerId: string): boolean {
        return equality.areEqual(this, a, b, layerId);
    }

    /**
     * Check an artefact's sort equations against the given artefact list.
     * All paths in one equation denote artefacts that must be provably equal.
     */
    public validateSortEquations(
        art: Artefact,
        artefacts: readonly Artefact[] = this.artefacts,
        layerId: string = art.layerId
    ): void {
        validateSortEquations(this, art, artefacts, layerId);
    }

    public validateDrawingEquations(artefacts: readonly Artefact[] = this.artefacts): void {
        validateDrawingEquations(this, artefacts);
    }

    /** @internal Transactional guard used by the mutation helpers. */
    public validatedMutation<T>(mutate: () => T): T {
        const savedArtefacts = this.artefacts;
        const savedDependencies = savedArtefacts.map(art => [art, art.dependencies] as const);
        const savedData = savedArtefacts.map(art => [art, { ...art.data }] as const);
        const savedChildren = savedArtefacts
            .filter((art): art is EqualityArtefact => art instanceof EqualityArtefact)
            .map(art => [art, art.children] as const);
        try {
            const result = mutate();
            this.validateDrawingEquations();
            return result;
        } catch (error) {
            this.artefacts = savedArtefacts;
            for (const [art, deps] of savedDependencies) art.dependencies = deps;
            for (const [art, data] of savedData) art.data = data;
            for (const [art, children] of savedChildren) art.setChildren(children);
            throw error;
        }
    }

    public validateEqualityDependencies(artefacts: Artefact[], layerId: string): void {
        validateEqualityDependencies(this, artefacts, layerId);
    }

    public addEqualityArtefactUnchecked(
        children: Artefact[],
        layerId: string,
        data: Record<string, any> = {},
        visible: boolean = true
    ): EqualityArtefact {
        return equality.addEqualityArtefactUnchecked(this, children, layerId, data, visible);
    }

    public newEqualityArtefact(
        artefacts: Artefact[],
        layerId?: string,
        data: Record<string, any> = {},
        visible: boolean = true
    ): EqualityArtefact {
        return equality.newEqualityArtefact(this, artefacts, layerId, data, visible);
    }

    newArtefact(
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string,
        validateEquations: boolean = true
    ): Artefact {
        return mutation.newArtefact(this, sortName, dependencies, data, layerId, validateEquations);
    }

    /**
     * Direct dependants: artefacts that reference `art` in any dependency slot.
     * Returns the dependant and the dep keys through which it references `art`.
     * Equality artefacts are included in the scan (they may reference artefacts),
     * but callers can filter them out; they cannot be duplicated.
     */
    public getDirectDependants(art: Artefact): { artefact: Artefact; depKeys: string[] }[] {
        return getDirectDependants(this, art);
    }

    public getTransitiveDependants(roots: Artefact[]): Artefact[] {
        return getTransitiveDependants(this, roots);
    }

    public duplicateArtefact(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string
    ): { artefact: Artefact; equality: EqualityArtefact } {
        return mutation.duplicateArtefact(this, original, dependencies, data, layerId);
    }

    /**
     * Duplicate `original` and optionally a selected set of dependants ("overdependances").
     *
     * Dependants are copied in dependency order (a dependant is copied after any
     * artefact it depends on that is also being copied). Dependencies are remapped:
     * - original -> primary copy
     * - an artefact in the copied set -> its copy
     * - otherwise -> the original dependency (unchanged)
     *
     * For the primary artefact, provided dependencies must be provably equal to the
     * original's dependencies (same rule as `duplicateArtefact`). For copied dependants,
     * remapped dependencies are used as-is.
     */
    public duplicateArtefacts(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string,
        alsoDuplicate: Artefact[] = []
    ): { created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> } {
        return mutation.duplicateArtefacts(this, original, dependencies, data, layerId, alsoDuplicate);
    }

    draw(context: D3Context): void {
        draw(this, context);
    }

    /**
     * Computes, once per draw, the reverse-dependency lookup used to inject a
     * boolean field per parent sort (a sort with exactly one dependency of the
     * artefact's sort) into the resolved data of every artefact.
     */
    public buildReverseDependencyInfo(): ReverseDependencyInfo {
        return buildReverseDependencyInfo(this);
    }

    getArtefacts(): Artefact[] {
        return this.artefacts;
    }

    /** @internal Replace the artefact list through the reactive owner. */
    public replaceArtefacts(next: Artefact[]): void {
        this.artefacts = next;
    }

    /** @internal The reactive layer map, for the extracted layer helpers. */
    public getLayersMap(): SvelteMap<string, Layer> {
        return this.layers;
    }

    /** @internal */
    public mintId(): string {
        return `a${this.nextArtefactId++}`;
    }

    /** @internal */
    public mintLayerId(): string {
        let candidate = `layer-${this.nextLayerId++}`;
        while (this.layers.has(candidate)) {
            candidate = `layer-${this.nextLayerId++}`;
        }
        return candidate;
    }

    /** @internal Advance the minting counter past an adopted id. */
    public advanceArtefactIdFromAdopted(id: string): void {
        const match = /^a(\d+)$/.exec(id);
        if (match) {
            this.nextArtefactId = Math.max(this.nextArtefactId, parseInt(match[1], 10) + 1);
        }
    }

    public adoptArtefact(
        id: string,
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId: string,
        visible: boolean = true
    ): Artefact {
        return mutation.adoptArtefact(this, id, sortName, dependencies, data, layerId, visible);
    }

    getArtefactById(id: string): Artefact | undefined {
        return mutation.getArtefactById(this, id);
    }

    moveArtefact(artefact: Artefact, delta: -1 | 1): void {
        mutation.moveArtefact(this, artefact, delta);
    }

    removeArtefact(target: Artefact): void {
        mutation.removeArtefact(this, target);
    }

    removeEqualityChild(eq: Artefact, childToRemove: Artefact): void {
        equality.removeEqualityChild(this, eq, childToRemove);
    }

    public consolidateEqualities(
        layerId?: string,
        preferredSurvivors?: ReadonlySet<Artefact>
    ): void {
        equality.consolidateEqualities(this, layerId, preferredSurvivors);
    }

    public areDependenciesEqual(a1: Artefact, a2: Artefact): boolean {
        return equality.areDependenciesEqual(a1, a2);
    }

    public areProvablyEqual(a: Artefact, b: Artefact): boolean {
        return equality.areProvablyEqual(this, a, b);
    }

    public mergeArtefacts(a1: Artefact, a2: Artefact): Artefact {
        return equality.mergeArtefacts(this, a1, a2);
    }

    clear(keepDefaultRoot: boolean = true): void {
        this.artefacts = [];
        this.layers.clear();
        this.focusedLayerId = null;
        this.ruleFlag = false;
        this.nextArtefactId = 1;
        if (keepDefaultRoot) {
            this.addLayer("root", "Root Layer", null, "#3498db", false);
        }
    }

    public forgetSvgRefs(): void {
        mutation.forgetSvgRefs(this);
    }

    /**
     * Replace this drawing's contents with another drawing's state while keeping
     * the instance (and therefore any live references to it). Used to rewind a
     * drawing to a checkpoint taken during proof recording.
     */
    public adoptStateFrom(other: Drawing): void {
        this.artefacts = other.artefacts;
        this.layers = other.layers;
        this.focusedLayerId = other.focusedLayerId;
        this.ruleFlag = other.ruleFlag;
        this.reversibleFlag = other.reversibleFlag;
        this.axiomFlag = other.axiomFlag;
        this.rocqProofStr = other.rocqProofStr;
        this.proofTraceStr = other.proofTraceStr;
        this.nextArtefactId = other.nextArtefactId;
        this.nextLayerId = other.nextLayerId;
        this.sortStore = other.sortStore;
    }
}
