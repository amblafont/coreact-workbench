import type { D3Context } from '../types';
import { SvelteMap } from 'svelte/reactivity';
import type { ProofTrace } from '../proof_trace';
import { getAttributeType, sortRankMap, withSliderDefaults } from './sorts';
import type { SortStore } from './sorts';
import {
    Layer, Artefact, EqualityArtefact,
    artefactChildren, buildEqualityAdjacency, buildEqualityAdjacencyFor,
    isEqualityConnected, resolveDependencyPath, tryResolveDependencyPath
} from './artefact.svelte.ts';
import type { ReverseDependencyInfo } from './artefact.svelte.ts';
import { generateFirstOrderReverseRules } from './rules';

export function checkRuleStructure(layers: Array<{ id: string; name: string; parentId: string | null }>): { isRule: boolean; reason?: string } {
    const rootLayers = layers.filter(l => l.parentId === null);

    // Rule condition 1: At most one root layer
    if (rootLayers.length > 1) {
        return {
            isRule: false,
            reason: `Drawing has ${rootLayers.length} root layers (at most 1 allowed).`
        };
    }

    // Rule condition 2: Depth at most 3
    const getLayerDepth = (layerId: string): number => {
        let depth = 0;
        let current: string | null = layerId;
        const visited = new Set<string>();
        while (current) {
            if (visited.has(current)) break;
            visited.add(current);
            depth++;
            const layer = layers.find(l => l.id === current);
            current = layer ? layer.parentId : null;
        }
        return depth;
    };

    for (const layer of layers) {
        const depth = getLayerDepth(layer.id);
        if (depth > 3) {
            return {
                isRule: false,
                reason: `Layer '${layer.name}' exceeds maximum allowed depth of 3 (current depth: ${depth}).`
            };
        }
    }

    // Rule condition 3: Exactly one child of the root layer that does not have any children
    if (rootLayers.length === 0) {
        return {
            isRule: false,
            reason: "Drawing has no root layer (a rule requires exactly one child of the root layer with no children)."
        };
    }

    const root = rootLayers[0];
    const rootChildren = layers.filter(l => l.parentId === root.id);
    const leafRootChildren = rootChildren.filter(child => {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        return childrenOfChild.length === 0;
    });

    if (leafRootChildren.length !== 1) {
        return {
            isRule: false,
            reason: `Root layer must have exactly 1 child layer without children, but found ${leafRootChildren.length}.`
        };
    }

    // Rule condition 4: Each child layer of the root layer has at most one child layer
    for (const child of rootChildren) {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        if (childrenOfChild.length > 1) {
            return {
                isRule: false,
                reason: `Child layer '${child.name}' of the root layer has ${childrenOfChild.length} child layers (at most 1 allowed).`
            };
        }
    }

    return { isRule: true };
}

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
            generateFirstOrderReverseRules(this);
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
        const layer = this.layers.get(layerId);
        if (!layer) {
            throw new Error(`Consistency Check Failed: Layer '${layerId}' does not exist.`);
        }
        if (layer.parentId === null) {
            return { provable: false, reason: `Layer '${layer.name}' has no parent layer.` };
        }

        const parentId: string = layer.parentId;
        const parentLayer = this.layers.get(parentId);
        const parentName = parentLayer ? parentLayer.name : parentId;

        const layerArtefacts = this.artefacts.filter(a => a.layerId === layerId);
        const parentArtefacts = this.artefacts.filter(b => b.layerId === parentId);

        const pattern: Artefact[] = [];
        const equalityConstraints: Array<{ children: Artefact[] }> = [];

        for (const art of layerArtefacts) {
            if (art.sortName === "Equality") {
                const children = artefactChildren(art);

                if (children.length < 2) {
                    return {
                        provable: false,
                        reason: `Degenerate equality artefact (fewer than 2 children) in layer '${layer.name}'.`
                    };
                }

                equalityConstraints.push({ children });
            } else {
                pattern.push(art);
            }
        }

        const patternSet = new Set<Artefact>(pattern);
        const sortRank = sortRankMap(this.sortStore);
        const assignment = new Map<Artefact, Artefact>();

        // Every equality check below happens at the same layer. Build the
        // adjacency graph once instead of rebuilding it inside areEqual() for
        // every candidate and every dependency.
        const equalityAdjacency = buildEqualityAdjacency(this, parentId);
        const areEqual = (a: Artefact, b: Artefact): boolean => isEqualityConnected(equalityAdjacency, a, b);
        const matchesExpected = (candidate: Artefact, expected: Artefact): boolean =>
            candidate === expected || areEqual(candidate, expected);

        const candidatesBySort = new Map<string, Artefact[]>();
        for (const cand of parentArtefacts) {
            let list = candidatesBySort.get(cand.sortName);
            if (!list) {
                list = [];
                candidatesBySort.set(cand.sortName, list);
            }
            list.push(cand);
        }
        const candidatesOf = (a: Artefact): Artefact[] => candidatesBySort.get(a.sortName) ?? [];

        interface EquationEndpoint { pattern: Artefact; path: string[] }
        interface EquationCheck { endpoints: EquationEndpoint[] | null }
        const equationChecks = new Map<Artefact, EquationCheck[]>();
        for (const a of pattern) {
            const def = this.sortStore.getSort(a.sortName);
            if (!def || def.equations.length === 0) continue;

            const checks: EquationCheck[] = def.equations.map(equation => {
                const endpoints: EquationEndpoint[] = [];
                for (const path of equation.paths) {
                    const endpoint = tryResolveDependencyPath(a, path);
                    if (!endpoint) return { endpoints: null };
                    endpoints.push({ pattern: endpoint, path });
                }
                return { endpoints };
            });
            equationChecks.set(a, checks);
        }

        const checkSortEquations = (
            a: Artefact,
            cand: Artefact,
            images: Map<Artefact, Artefact>,
            partial: boolean
        ): boolean => {
            for (const check of equationChecks.get(a) ?? []) {
                if (!check.endpoints) return false;
                const hosts = check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));
                if (hosts.some(host => host === undefined)) return false;

                const values = check.endpoints.map(endpoint =>
                    patternSet.has(endpoint.pattern) ? images.get(endpoint.pattern) : endpoint.pattern
                );
                // A pattern endpoint may be assigned after the artefact whose
                // equation mentions it; its image is checked when that endpoint
                // is assigned and again at the leaf.
                if (values.some(value => value === undefined)) {
                    if (!partial) return false;
                    continue;
                }

                const firstHost = hosts[0]!;
                const firstValue = values[0]!;
                if (!areEqual(firstHost, firstValue)) return false;
                for (let i = 1; i < hosts.length; i++) {
                    if (!areEqual(firstHost, hosts[i]!) || !areEqual(firstValue, values[i]!)) {
                        return false;
                    }
                }
            }
            return true;
        };

        // When a dependent artefact is assigned before one of the artefacts it
        // refers to, remember where that reference's image must land.
        interface ForwardConstraint { expected: Artefact }
        const constraints = new Map<Artefact, ForwardConstraint[]>();

        const candidateIsAllowed = (a: Artefact, cand: Artefact): boolean => {
            for (const constraint of constraints.get(a) ?? []) {
                if (!matchesExpected(cand, constraint.expected)) return false;
            }
            for (const [key, dep] of Object.entries(a.dependencies)) {
                const hostDep = cand.dependencies[key];
                if (hostDep === undefined) return false;
                if (patternSet.has(dep)) {
                    const image = assignment.get(dep);
                    if (image !== undefined && !matchesExpected(hostDep, image)) return false;
                } else if (!matchesExpected(hostDep, dep)) {
                    return false;
                }
            }
            return checkSortEquations(a, cand, assignment, true);
        };

        const feasibleChoices = (a: Artefact): Artefact[] => {
            const choices: Artefact[] = [];
            for (const cand of candidatesOf(a)) {
                if (candidateIsAllowed(a, cand)) choices.push(cand);
            }
            return choices;
        };

        const checkEqualityConstraints = (): boolean => {
            for (const c of equalityConstraints) {
                const imgs: Artefact[] = [];
                for (const child of c.children) {
                    const img = patternSet.has(child) ? assignment.get(child) : child;
                    if (!img) return false;
                    imgs.push(img);
                }
                for (let i = 1; i < imgs.length; i++) {
                    if (!areEqual(imgs[0], imgs[i])) return false;
                }
            }
            for (const [a, cand] of assignment) {
                if (!checkSortEquations(a, cand, assignment, false)) return false;
            }
            return true;
        };

        const backtrack = (): boolean => {
            // Most-constrained-first: assigning scarce, highly constraining
            // artefacts early prunes whole branches at once.
            let next: Artefact | null = null;
            let nextChoices: Artefact[] = [];
            let bestSize = Infinity;
            let bestScore = -Infinity;
            for (const a of pattern) {
                if (assignment.has(a)) continue;
                const choices = feasibleChoices(a);
                if (choices.length === 0) return false;
                let depCount = 0;
                for (const dep of Object.values(a.dependencies)) {
                    if (patternSet.has(dep)) depCount++;
                }
                const score = depCount * 100000 + (sortRank.get(a.sortName) ?? -1);
                if (choices.length < bestSize || (choices.length === bestSize && score > bestScore)) {
                    bestSize = choices.length;
                    bestScore = score;
                    next = a;
                    nextChoices = choices;
                }
            }

            if (!next) return checkEqualityConstraints();

            const a = next;
            for (const cand of nextChoices) {
                const added: Array<{ dep: Artefact; constraint: ForwardConstraint }> = [];
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (!patternSet.has(dep) || assignment.has(dep)) continue;
                    const hostDep = cand.dependencies[key];
                    if (!hostDep) continue;
                    const constraint: ForwardConstraint = { expected: hostDep };
                    const list = constraints.get(dep) ?? [];
                    list.push(constraint);
                    constraints.set(dep, list);
                    added.push({ dep, constraint });
                }
                for (const check of equationChecks.get(a) ?? []) {
                    if (!check.endpoints) continue;
                    const hosts = check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));
                    check.endpoints.forEach((endpoint, index) => {
                        if (!patternSet.has(endpoint.pattern) || assignment.has(endpoint.pattern)) return;
                        const host = hosts[index];
                        if (!host) return;
                        const constraint: ForwardConstraint = { expected: host };
                        const list = constraints.get(endpoint.pattern) ?? [];
                        list.push(constraint);
                        constraints.set(endpoint.pattern, list);
                        added.push({ dep: endpoint.pattern, constraint });
                    });
                }

                assignment.set(a, cand);
                if (backtrack()) return true;
                assignment.delete(a);
                for (const { dep, constraint } of added) {
                    const list = constraints.get(dep)!;
                    const index = list.indexOf(constraint);
                    if (index >= 0) list.splice(index, 1);
                }
            }
            return false;
        };

        if (backtrack()) {
            return { provable: true, match: new Map(assignment) };
        }

        return {
            provable: false,
            reason: `Layer '${layer.name}' has no match in parent layer '${parentName}' compatible with its dependencies up to provable equality.`
        };
    }

    public addLayer(
        id: string,
        name: string,
        parentId: string | null = null,
        color: string = "#3498db",
        colorEnabled: boolean = false,
        visible: boolean = true
    ): Layer {
        if (this.layers.has(id)) {
            throw new Error(`Layer with id '${id}' already exists.`);
        }
        if (parentId !== null && !this.layers.has(parentId)) {
            throw new Error(`Parent layer '${parentId}' does not exist.`);
        }
        const layer = new Layer(id, name, parentId, color, colorEnabled, visible);
        this.layers.set(id, layer);
        return layer;
    }

    public isLayerVisible(layerId: string): boolean {
        let current: string | null = layerId;
        while (current && this.layers.has(current)) {
            const layer: Layer = this.layers.get(current)!;
            if (!layer.visible) {
                return false;
            }
            current = layer.parentId;
        }
        return true;
    }

    public getLayer(id: string): Layer | undefined {
        return this.layers.get(id);
    }

    public getAllLayers(): Layer[] {
        return Array.from(this.layers.values());
    }

    public getFocusedLayerId(): string | null {
        return this.focusedLayerId;
    }

    public setFocusedLayer(id: string | null): void {
        if (id !== null && !this.layers.has(id)) {
            throw new Error(`Layer '${id}' does not exist.`);
        }
        this.focusedLayerId = id;
    }

    public getAncestors(layerId: string): Set<string> {
        const ancestors = new Set<string>();
        let current: string | null = layerId;
        while (current && this.layers.has(current)) {
            ancestors.add(current);
            const layer: Layer = this.layers.get(current)!;
            current = layer.parentId;
        }
        return ancestors;
    }

    public getLayerDepth(layerId: string): number {
        let depth = 0;
        let current: string | null = layerId;
        const visited = new Set<string>();
        while (current && this.layers.has(current) && !visited.has(current)) {
            visited.add(current);
            depth++;
            const layer: Layer = this.layers.get(current)!;
            current = layer.parentId;
        }
        return depth;
    }

    public getBestLayerForDependencies(depLayerIds: string[]): string | null {
        if (depLayerIds.length === 0) return null;
        let bestId = depLayerIds[0];
        let bestDepth = this.getLayerDepth(bestId);
        for (let i = 1; i < depLayerIds.length; i++) {
            const depth = this.getLayerDepth(depLayerIds[i]);
            if (depth > bestDepth) {
                bestDepth = depth;
                bestId = depLayerIds[i];
            }
        }
        const allowed = this.getAncestors(bestId);
        for (const id of depLayerIds) {
            if (!allowed.has(id)) return null;
        }
        return bestId;
    }

    public getDescendants(layerId: string): Set<string> {
        const descendants = new Set<string>();
        descendants.add(layerId);

        let addedNew = true;
        while (addedNew) {
            addedNew = false;
            for (const layer of this.layers.values()) {
                if (layer.parentId && descendants.has(layer.parentId) && !descendants.has(layer.id)) {
                    descendants.add(layer.id);
                    addedNew = true;
                }
            }
        }
        return descendants;
    }

    public removeLayer(layerId: string): void {
        if (!this.layers.has(layerId)) return;

        const descendants = this.getDescendants(layerId);

        // Remove all artefacts in any of these layers
        this.artefacts = this.artefacts.filter(art => !descendants.has(art.layerId));

        // Remove the layers
        for (const id of descendants) {
            this.layers.delete(id);
        }

        if (this.focusedLayerId && descendants.has(this.focusedLayerId)) {
            this.focusedLayerId = null;
        }

        // If all layers were deleted, re-create default root layer
        if (this.layers.size === 0) {
            this.addLayer("root", "Root Layer", null, "#3498db", false);
        }
    }

    // Deep-copy a layer together with all of its descendants (see
    // getDescendants) as a sibling of the original: the new subtree mirrors the
    // shape, colours and visibility of the source and has the same ancestor
    // chain, so every copied artefact still satisfies the layer rules that its
    // original satisfied.
    //
    // Artefacts are copied structurally rather than as "provably equal"
    // duplicates: dependencies that stay inside the subtree are remapped to the
    // copies, dependencies reaching outside keep pointing at the originals.
    // Nothing outside the subtree can depend on a subtree artefact, because a
    // dependency may only target the artefact's own layer or an ancestor, so the
    // subtree is already the full reverse-dependency closure.
    public duplicateLayerSubtree(layerId: string, name?: string): Layer {
        const original = this.layers.get(layerId);
        if (!original) {
            throw new Error(`Consistency Check Failed: Layer '${layerId}' does not exist.`);
        }

        const subtree = this.getDescendants(layerId);
        const idMap = new Map<string, string>();
        let newRoot: Layer | null = null;

        for (const layer of this.getLayersTopological()) {
            if (!subtree.has(layer.id)) continue;
            const isCopyRoot = layer.id === layerId;
            const newId = this.mintLayerId();
            idMap.set(layer.id, newId);
            const copy = this.addLayer(
                newId,
                isCopyRoot ? (name ?? `${original.name} (copy)`) : `${layer.name} (copy)`,
                // Descendant parents are always in the subtree and already
                // mapped (topological order); the copy root keeps the original's.
                layer.parentId === null ? null : (idMap.get(layer.parentId) ?? layer.parentId),
                layer.color,
                layer.colorEnabled,
                layer.visible
            );
            if (isCopyRoot) newRoot = copy;
        }

        // Copy artefacts parents-first so that a copy's remapped dependencies
        // are themselves copies by the time they are needed.
        const copies = new Map<Artefact, Artefact>();
        let pending = this.artefacts.filter(art => subtree.has(art.layerId));
        while (pending.length > 0) {
            const nextIndex = pending.findIndex(art =>
                Object.values(art.dependencies)
                    .every(dep => !subtree.has(dep.layerId) || copies.has(dep))
            );
            if (nextIndex === -1) {
                throw new Error(`Consistency Check Failed: Cyclic dependencies among the artefacts of layer '${original.name}'.`);
            }
            const [art] = pending.splice(nextIndex, 1);

            const dependencies: Record<string, Artefact> = {};
            for (const [depKey, dep] of Object.entries(art.dependencies)) {
                dependencies[depKey] = copies.get(dep) ?? dep;
            }
            const data = JSON.parse(JSON.stringify(art.data));
            const targetLayerId = idMap.get(art.layerId)!;

            copies.set(
                art,
                (art.sortName === "Equality" || art instanceof EqualityArtefact)
                    ? this.newEqualityArtefact(Object.values(dependencies), targetLayerId, data)
                    : this.newArtefact(art.sortName, dependencies, data, targetLayerId)
            );
        }

        return newRoot!;
    }

    // Move `artefact` to `targetLayerId`, relocating any artefacts whose layer
    // would otherwise violate the layer hierarchy. Dependencies that would no
    // longer be at or above the target layer, and dependents that would no
    // longer be at or below it, are moved to the target layer as well. The
    // relocation is iterated to a fixed point so transitive conflicts are
    // resolved too.
    //
    // Returns the additional artefacts whose layer changed (excluding
    // `artefact` itself, and excluding equalities merged away), in drawing
    // order. A move that is already consistent returns an empty list.
    public setArtefactLayer(artefact: Artefact, targetLayerId: string): Artefact[] {
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Layer '${targetLayerId}' does not exist.`);
        }
        if (artefact.layerId === targetLayerId) {
            return [];
        }

        const moved = this.collectLayerRelocation(artefact, targetLayerId);

        // Apply the relocation provisionally so equality validation sees the
        // final layer assignment. Roll back if an equality cannot live there.
        const previousLayers = new Map<Artefact, string>();
        for (const art of moved) {
            previousLayers.set(art, art.layerId);
            art.layerId = targetLayerId;
        }

        try {
            for (const art of moved) {
                if (art.sortName === "Equality") {
                    this.validateEqualityDependencies(artefactChildren(art), targetLayerId);
                }
            }
            this.validateDrawingEquations();
        } catch (err) {
            for (const [art, layerId] of previousLayers) {
                art.layerId = layerId;
            }
            throw err;
        }

        // Merge equalities that now share children on the target layer, keeping
        // the moved ones alive where possible.
        const movedEqualities = new Set(moved.filter(art => art.sortName === "Equality"));
        this.consolidateEqualities(targetLayerId, movedEqualities);

        return moved.filter(art =>
            art !== artefact && this.artefacts.includes(art)
        );
    }

    // The set of artefacts that must join `artefact` on `targetLayerId` so that
    // every dependency sits in the target layer or one of its ancestors, and
    // every dependent sits in the target layer or one of its descendants.
    private collectLayerRelocation(artefact: Artefact, targetLayerId: string): Artefact[] {
        const allowedAncestors = this.getAncestors(targetLayerId);
        const allowedDescendants = this.getDescendants(targetLayerId);

        const dependents = new Map<Artefact, Artefact[]>();
        for (const art of this.artefacts) {
            for (const dep of Object.values(art.dependencies)) {
                const list = dependents.get(dep);
                if (list) {
                    list.push(art);
                } else {
                    dependents.set(dep, [art]);
                }
            }
        }

        const moving = new Set<Artefact>([artefact]);
        const queue = [artefact];
        while (queue.length > 0) {
            const current = queue.shift()!;

            for (const dep of Object.values(current.dependencies)) {
                if (!allowedAncestors.has(dep.layerId) && !moving.has(dep)) {
                    moving.add(dep);
                    queue.push(dep);
                }
            }

            for (const dependent of dependents.get(current) ?? []) {
                if (!allowedDescendants.has(dependent.layerId) && !moving.has(dependent)) {
                    moving.add(dependent);
                    queue.push(dependent);
                }
            }
        }

        return this.artefacts.filter(art => moving.has(art));
    }

    public getLayersTopological(): Layer[] {
        const result: Layer[] = [];
        const visited = new Set<string>();

        const visit = (layerId: string) => {
            if (visited.has(layerId)) return;
            const layer = this.layers.get(layerId);
            if (!layer) return;
            if (layer.parentId && this.layers.has(layer.parentId) && !visited.has(layer.parentId)) {
                visit(layer.parentId);
            }
            visited.add(layerId);
            result.push(layer);
        };

        for (const layerId of this.layers.keys()) {
            visit(layerId);
        }
        return result;
    }

    public areEqual(a: Artefact, b: Artefact, layerId: string): boolean {
        if (a === b) return true;
        return isEqualityConnected(buildEqualityAdjacency(this, layerId), a, b);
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
        const def = this.sortStore.getSort(art.sortName);
        if (!def || def.equations.length === 0) return;
        const adj = buildEqualityAdjacencyFor(artefacts, this.getAncestors(layerId));
        for (const eq of def.equations) {
            const endpoints = eq.paths.map(path => resolveDependencyPath(art, path));
            const first = endpoints[0];
            for (let i = 1; i < endpoints.length; i++) {
                if (!isEqualityConnected(adj, first, endpoints[i])) {
                    throw new Error(
                        `Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (sort '${art.sortName}') violates equation '${eq.raw}': ` +
                        `'${first.data.label || first.sortName}' and '${endpoints[i].data.label || endpoints[i].sortName}' are not provably equal.`
                    );
                }
            }
        }
    }

    /** Check every artefact in a drawing against its sort equations. */
    public validateDrawingEquations(artefacts: readonly Artefact[] = this.artefacts): void {
        const adjByLayer = new Map<string, Map<Artefact, Set<Artefact>>>();
        for (const art of artefacts) {
            const def = this.sortStore.getSort(art.sortName);
            if (!def || def.equations.length === 0) continue;
            let adj = adjByLayer.get(art.layerId);
            if (!adj) {
                adj = buildEqualityAdjacencyFor(artefacts, this.getAncestors(art.layerId));
                adjByLayer.set(art.layerId, adj);
            }
            for (const eq of def.equations) {
                const endpoints = eq.paths.map(path => resolveDependencyPath(art, path));
                const first = endpoints[0];
                for (let i = 1; i < endpoints.length; i++) {
                    if (!isEqualityConnected(adj, first, endpoints[i])) {
                        throw new Error(
                            `Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (sort '${art.sortName}') violates equation '${eq.raw}': ` +
                            `'${first.data.label || first.sortName}' and '${endpoints[i].data.label || endpoints[i].sortName}' are not provably equal.`
                        );
                    }
                }
            }
        }
    }

    /**
     * Run a mutation that may invalidate sort equations. On failure the drawing
     * is restored so a rejected edit never leaves it in an inconsistent state.
     */
    private validatedMutation<T>(mutate: () => T): T {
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
        const uniqueArtefacts = Array.from(new Set(artefacts));
        if (uniqueArtefacts.length < 2) {
            throw new Error("Consistency Check Failed: An equality artefact must connect at least two distinct artefacts.");
        }

        const allowedAncestors = this.getAncestors(layerId);

        // 1. Validate sort uniformity & layer hierarchy
        const firstSort = uniqueArtefacts[0].sortName;
        for (const art of uniqueArtefacts) {
            if (art.sortName !== firstSort) {
                throw new Error(`Consistency Check Failed: All artefacts in an equality artefact must be of the same sort. Found '${firstSort}' and '${art.sortName}'.`);
            }
            if (!allowedAncestors.has(art.layerId)) {
                const artLayerName = this.layers.get(art.layerId)?.name || art.layerId;
                const targetLayerName = this.layers.get(layerId)?.name || layerId;
                throw new Error(`Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (in layer '${artLayerName}') is not in layer '${targetLayerName}' or any of its lower ancestor layers.`);
            }
        }

        // 2. Pairwise dependency check against first artefact
        const sortDef = this.sortStore.getSort(firstSort);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${firstSort}' is not defined.`);
        }

        const firstArt = uniqueArtefacts[0];
        for (let i = 1; i < uniqueArtefacts.length; i++) {
            const otherArt = uniqueArtefacts[i];

            for (const [depKey] of Object.entries(sortDef.dependencies)) {
                const firstDep = firstArt.dependencies[depKey];
                const otherDep = otherArt.dependencies[depKey];

                if (!firstDep || !otherDep) {
                    throw new Error(`Consistency Check Failed: Missing artefact dependency '${depKey}' for equality check.`);
                }
                if (!this.areEqual(firstDep, otherDep, layerId)) {
                    throw new Error(`Consistency Check Failed: Dependencies '${depKey}' of artefacts '${firstArt.data.label || firstArt.sortName}' and '${otherArt.data.label || otherArt.sortName}' are not equal at layer '${layerId}'.`);
                }
            }
        }
    }

    public addEqualityArtefactUnchecked(
        children: Artefact[],
        layerId: string,
        data: Record<string, any> = {},
        visible: boolean = true
    ): EqualityArtefact {
        const eq = new EqualityArtefact(this.mintId(), children, data, layerId, visible);
        this.artefacts.push(eq);
        this.consolidateEqualities(layerId, new Set([eq]));
        return eq;
    }

    public newEqualityArtefact(
        artefacts: Artefact[],
        layerId?: string,
        data: Record<string, any> = {},
        visible: boolean = true
    ): EqualityArtefact {
        const targetLayerId = layerId || (this.layers.size > 0 ? Array.from(this.layers.keys())[0] : "root");
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
        }

        const inputSet = new Set(artefacts);
        if (inputSet.size < 2) {
            throw new Error("Consistency Check Failed: An equality artefact must connect at least two distinct artefacts.");
        }

        // Search for overlapping equality artefacts on the exact SAME layer
        const sameLayerEqualities = this.artefacts.filter(
            art => (art instanceof EqualityArtefact || art.sortName === "Equality") && art.layerId === targetLayerId
        );

        const overlapping: Artefact[] = [];
        for (const eq of sameLayerEqualities) {
            const children = artefactChildren(eq);
            if (children.some(c => inputSet.has(c))) {
                overlapping.push(eq);
            }
        }

        if (overlapping.length > 0) {
            const combinedChildrenSet = new Set<Artefact>(inputSet);
            for (const eq of overlapping) {
                const children = artefactChildren(eq);
                children.forEach(c => combinedChildrenSet.add(c));
            }

            const combinedChildren = Array.from(combinedChildrenSet);
            this.validateEqualityDependencies(combinedChildren, targetLayerId);

            const mainEq = overlapping[0];
            let resultEq: EqualityArtefact;
            if (mainEq instanceof EqualityArtefact) {
                mainEq.setChildren(combinedChildren);
                Object.assign(mainEq.data, data);
                if (visible !== undefined) mainEq.visible = visible;
                resultEq = mainEq;
            } else {
                const idx = this.artefacts.indexOf(mainEq);
                resultEq = new EqualityArtefact(this.mintId(), combinedChildren, { ...mainEq.data, ...data }, targetLayerId, visible);
                if (idx !== -1) this.artefacts[idx] = resultEq;
            }

            for (let i = 1; i < overlapping.length; i++) {
                const toRemove = overlapping[i];
                this.artefacts = this.artefacts.filter(a => a !== toRemove);
            }

            this.consolidateEqualities(targetLayerId, new Set([resultEq]));
            return resultEq;
        } else {
            const initialChildren = Array.from(inputSet);
            this.validateEqualityDependencies(initialChildren, targetLayerId);

            const newEq = new EqualityArtefact(this.mintId(), initialChildren, data, targetLayerId, visible);
            this.artefacts.push(newEq);
            this.consolidateEqualities(targetLayerId, new Set([newEq]));
            return newEq;
        }
    }

    newArtefact(
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string,
        validateEquations: boolean = true
    ): Artefact {
        if (sortName === "Equality") {
            const children: Artefact[] = [];
            if (Array.isArray(data.children)) {
                children.push(...data.children);
            } else {
                for (const val of Object.values(dependencies)) {
                    if (val) {
                        children.push(val);
                    }
                }
            }
            return this.newEqualityArtefact(children, layerId, data);
        }

        const sortDef = this.sortStore.getSort(sortName);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${sortName}' is not defined.`);
        }

        // A slider left out of `data` falls back to its declared default.
        const resolvedData = withSliderDefaults(sortDef, data);

        const targetLayerId = layerId || (this.layers.size > 0 ? Array.from(this.layers.keys())[0] : "root");
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
        }

        const allowedAncestors = this.getAncestors(targetLayerId);

        // 1. Validate Dependencies
        for (const [depKey, expectedSortName] of Object.entries(sortDef.dependencies)) {
            const providedValue = dependencies[depKey];

            if (!providedValue) {
                throw new Error(`Consistency Check Failed: Missing dependency '${depKey}' for artefact of sort '${sortName}'.`);
            }
            if (providedValue.sortName !== expectedSortName) {
                throw new Error(`Consistency Check Failed: Dependency '${depKey}' expected sort '${expectedSortName}', but got '${providedValue.sortName}'.`);
            }
            // Hierarchy validation: dependency layer must be in allowedAncestors
            if (!allowedAncestors.has(providedValue.layerId)) {
                const depLayerName = this.layers.get(providedValue.layerId)?.name || providedValue.layerId;
                const targetLayerName = this.layers.get(targetLayerId)?.name || targetLayerId;
                throw new Error(`Consistency Check Failed: Dependency '${depKey}' (in layer '${depLayerName}') is not in layer '${targetLayerName}' or any of its lower ancestor layers.`);
            }
        }

        // Verify no extra unexpected dependencies were provided
        for (const providedKey of Object.keys(dependencies)) {
            if (!sortDef.dependencies[providedKey]) {
                throw new Error(`Consistency Check Failed: Unexpected dependency '${providedKey}' provided for artefact of sort '${sortName}'.`);
            }
        }

        // 2. Validate Data Attributes (Strict Check)
        for (const [attrName, attrType] of Object.entries(sortDef.attributes)) {
            const value = resolvedData[attrName];
            if (value === undefined) {
                throw new Error(`Consistency Check Failed: Missing data attribute '${attrName}' for artefact of sort '${sortName}'.`);
            }

            // Primitive type checking
            const typeName = getAttributeType(attrType);
            const expectedJsType = typeName === "slider" ? "number" : typeName;
            if (expectedJsType === "position" || expectedJsType === "relativePosition") {
                if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "number" || typeof value[1] !== "number") {
                    throw new Error(`Consistency Check Failed: Data attribute '${attrName}' expected to be of primitive type '${typeName}' ([number, number]), but got ${JSON.stringify(value)}.`);
                }
            } else if (typeof value !== expectedJsType) {
                throw new Error(`Consistency Check Failed: Data attribute '${attrName}' expected to be '${typeName}', but got '${typeof value}'.`);
            }
        }

        // Check for unexpected properties
        for (const key of Object.keys(resolvedData)) {
            if (key === "label") {
                if (typeof resolvedData[key] !== "string") {
                    throw new Error(`Consistency Check Failed: Data attribute 'label' expected to be 'string', but got '${typeof resolvedData[key]}'.`);
                }
            } else if (sortDef.attributes[key] === undefined) {
                throw new Error(`Consistency Check Failed: Unexpected data attribute '${key}' provided for sort '${sortName}'.`);
            }
        }

        const artefact = new Artefact(this.mintId(), sortDef.name, { ...dependencies }, resolvedData, sortDef.drawFunction, targetLayerId);
        if (validateEquations) {
            this.validateSortEquations(artefact);
        }
        this.artefacts.push(artefact);
        
        return artefact;
    }

    /**
     * Direct dependants: artefacts that reference `art` in any dependency slot.
     * Returns the dependant and the dep keys through which it references `art`.
     * Equality artefacts are included in the scan (they may reference artefacts),
     * but callers can filter them out; they cannot be duplicated.
     */
    public getDirectDependants(art: Artefact): { artefact: Artefact; depKeys: string[] }[] {
        const result: { artefact: Artefact; depKeys: string[] }[] = [];
        for (const other of this.artefacts) {
            if (other === art) continue;
            const depKeys: string[] = [];
            for (const [depKey, dep] of Object.entries(other.dependencies)) {
                if (dep === art) depKeys.push(depKey);
            }
            if (depKeys.length > 0) {
                result.push({ artefact: other, depKeys });
            }
        }
        return result;
    }

    /**
     * Transitive closure of direct dependants starting from `roots`.
     * The returned list is in drawing order and does not include the roots.
     */
    public getTransitiveDependants(roots: Artefact[]): Artefact[] {
        const rootSet = new Set(roots);
        const seen = new Set<Artefact>();
        const queue = [...roots];
        while (queue.length > 0) {
            const current = queue.shift()!;
            for (const { artefact } of this.getDirectDependants(current)) {
                if (rootSet.has(artefact) || seen.has(artefact)) continue;
                seen.add(artefact);
                queue.push(artefact);
            }
        }
        return this.artefacts.filter(a => seen.has(a));
    }

    public duplicateArtefact(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string
    ): { artefact: Artefact; equality: EqualityArtefact } {
        const result = this.duplicateArtefacts(original, dependencies, data, layerId, []);
        return { artefact: result.created[0].artefact, equality: result.created[0].equality };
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
        return this.validatedMutation(() => this._duplicateArtefactsImpl(original, dependencies, data, layerId, alsoDuplicate));
    }

    private _duplicateArtefactsImpl(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string,
        alsoDuplicate: Artefact[] = []
    ): { created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> } {
        if (!this.artefacts.includes(original)) {
            throw new Error("Consistency Check Failed: Cannot duplicate an artefact that does not exist in the drawing.");
        }
        if (original.sortName === "Equality" || original instanceof EqualityArtefact) {
            throw new Error("Consistency Check Failed: Cannot duplicate an equality artefact.");
        }

        const targetLayerId = layerId || original.layerId;
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
        }

        const sortDef = this.sortStore.getSort(original.sortName);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${original.sortName}' is not defined.`);
        }

        // Validate primary dependencies (same semantics as before).
        for (const [depKey] of Object.entries(sortDef.dependencies)) {
            const origDep = original.dependencies[depKey];
            const newDep = dependencies[depKey];
            if (!newDep) {
                throw new Error(`Consistency Check Failed: Missing dependency '${depKey}' for artefact of sort '${original.sortName}'.`);
            }
            if (!origDep) {
                throw new Error(`Consistency Check Failed: Original artefact is missing dependency '${depKey}'.`);
            }
            if (!this.areEqual(origDep, newDep, targetLayerId)) {
                throw new Error(`Consistency Check Failed: Dependency '${depKey}' for duplicate of '${original.data.label || original.sortName}' must be provably equal to the original's dependency '${origDep.data.label || origDep.sortName}'.`);
            }
        }

        // Validate/normalize the also-duplicate set.
        const uniqueAlso: Artefact[] = [];
        const seen = new Set<Artefact>();
        for (const art of alsoDuplicate) {
            if (art === original) continue;
            if (seen.has(art)) continue;
            if (!this.artefacts.includes(art)) {
                throw new Error("Consistency Check Failed: Cannot duplicate an artefact that does not exist in the drawing.");
            }
            if (art.sortName === "Equality" || art instanceof EqualityArtefact) {
                throw new Error("Consistency Check Failed: Cannot duplicate an equality artefact.");
            }
            seen.add(art);
            uniqueAlso.push(art);
        }

        // Ensure selected dependants actually depend (directly or transitively) on
        // the duplicated set; otherwise copying them would be surprising. We only
        // require that they are within the transitive dependant closure of original.
        const allowed = new Set<Artefact>(this.getTransitiveDependants([original]));
        for (const art of uniqueAlso) {
            if (!allowed.has(art)) {
                throw new Error(`Consistency Check Failed: Artefact '${art.data.label || art.sortName}' does not depend on the duplicated artefact.`);
            }
        }

        // Order dependants so dependencies inside the copied set come first.
        const pending = [...uniqueAlso];
        const ordered: Artefact[] = [];
        const orderedSet = new Set<Artefact>();
        while (pending.length > 0) {
            const nextIndex = pending.findIndex(art =>
                Object.values(art.dependencies).every(dep => dep === original || !seen.has(dep) || orderedSet.has(dep))
            );
            if (nextIndex === -1) {
                throw new Error("Consistency Check Failed: Cyclic dependencies among artefacts selected for duplication.");
            }
            const [next] = pending.splice(nextIndex, 1);
            ordered.push(next);
            orderedSet.add(next);
        }

        const copies = new Map<Artefact, Artefact>();
        const created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> = [];

        const primary = this.newArtefact(original.sortName, dependencies, JSON.parse(JSON.stringify(data)), targetLayerId);
        primary.visible = original.visible;
        const primaryEquality = this.newEqualityArtefact([original, primary], targetLayerId);
        copies.set(original, primary);
        created.push({ original, artefact: primary, equality: primaryEquality });

        for (const art of ordered) {
            const remappedDeps: Record<string, Artefact> = {};
            for (const [depKey, dep] of Object.entries(art.dependencies)) {
                remappedDeps[depKey] = copies.get(dep) ?? dep;
            }
            const copy = this.newArtefact(art.sortName, remappedDeps, JSON.parse(JSON.stringify(art.data)), art.layerId);
            copy.visible = art.visible;
            const equality = this.newEqualityArtefact([art, copy], art.layerId);
            copies.set(art, copy);
            created.push({ original: art, artefact: copy, equality });
        }

        return { created };
    }

    draw(context: D3Context): void {
        // 1. Initialize context for all defined sorts (e.g., for SVG defs/markers)
        for (const sortDef of this.sortStore.getAllSorts()) {
            if (sortDef.initContext) {
                sortDef.initContext(context);
            }
        }

        // 2. Build reverse-dependency info: one boolean field per parent sort
        const reverseInfo = this.buildReverseDependencyInfo();

        // 3. Draw layers in topological order
        const orderedLayers = this.getLayersTopological();
        for (const layer of orderedLayers) {
            const layerGroup = context.append("g")
                .attr("class", "layer-group")
                .attr("data-layer-id", layer.id);

            if (!this.isLayerVisible(layer.id)) {
                layerGroup.attr("display", "none");
            }

            // Draw artefacts belonging to this layer
            const layerArtefacts = this.artefacts.filter(a => a.layerId === layer.id);
            const isLayerVisible = (layerId: string) => this.isLayerVisible(layerId);
            for (const artefact of layerArtefacts) {
                if (!artefact.visible) continue;
                const sortDef = this.sortStore.getSort(artefact.sortName);
                artefact.draw(layerGroup, isLayerVisible, reverseInfo, sortDef, (n) => this.sortStore.getSort(n));
                if (this.focusedLayerId !== null) {
                    const focused = this.isFocused(artefact);
                    if (artefact.svgElement && artefact.svgElement.attr) {
                        artefact.svgElement.attr("opacity", focused ? 1.0 : 0.5);
                    }
                }
            }

            // Apply partial layer color if colorEnabled
            if (layer.colorEnabled && layer.color) {
                layerGroup.classed("layer-colored", true);
                layerGroup.selectAll("line, path").attr("stroke", layer.color);
                layerGroup.selectAll("circle").attr("stroke", layer.color).attr("fill", layer.color);
            }
        }
    }

    /**
     * Computes, once per draw, the reverse-dependency lookup used to inject a
     * boolean field per parent sort (a sort with exactly one dependency of the
     * artefact's sort) into the resolved data of every artefact.
     */
    public buildReverseDependencyInfo(): ReverseDependencyInfo {
        const fieldsFor = new Map<string, string[]>();
        const singleDepSort = new Map<string, string>();

        const sortDefMap = new Map<string, string>();
        for (const sortDef of this.sortStore.getAllSorts()) {
            const depEntries = Object.entries(sortDef.dependencies);
            if (depEntries.length !== 1) continue;
            const depSortName = depEntries[0][1];
            if (!this.sortStore.getSort(depSortName)) continue;

            // Use the leaf name so structure-instantiated sorts (e.g.
            // doublecategory.vertical.isMono, localName "vertical.isMono")
            // inject the same field as their base sort ("isMono"), which the
            // shared draw functions read.
            const rawName = sortDef.localName ?? sortDef.name;
            const fieldName = rawName.includes('.') ? rawName.split('.').pop()! : rawName;
            sortDefMap.set(sortDef.name, fieldName);
            singleDepSort.set(sortDef.name, depSortName);
            let list = fieldsFor.get(depSortName);
            if (!list) {
                list = [];
                fieldsFor.set(depSortName, list);
            }
            if (!list.includes(fieldName)) list.push(fieldName);
        }

        const present = new Map<Artefact, Set<string>>();
        for (const art of this.artefacts) {
            if (!this.isLayerVisible(art.layerId)) continue;
            if (!art.visible) continue;
            const depSortName = singleDepSort.get(art.sortName);
            if (!depSortName) continue;

            const depValues = Object.values(art.dependencies);
            if (depValues.length !== 1) continue;
            const depArtefact = depValues[0];

            let set = present.get(depArtefact);
            if (!set) {
                set = new Set();
                present.set(depArtefact, set);
            }
            const fieldName = sortDefMap.get(art.sortName) ?? art.sortName;
            set.add(fieldName);
            set.add(art.sortName);
        }

        return { fieldsFor, present };
    }

    getArtefacts(): Artefact[] {
        return this.artefacts;
    }

    private mintId(): string {
        return `a${this.nextArtefactId++}`;
    }

    private mintLayerId(): string {
        let candidate = `layer-${this.nextLayerId++}`;
        while (this.layers.has(candidate)) {
            candidate = `layer-${this.nextLayerId++}`;
        }
        return candidate;
    }

    // Restore a persisted artefact carrying its own stable id (e.g. legacy
    // `art_N` or freshly-minted `aN`), advancing the minting counter past
    // adopted ids and rejecting duplicates.
    public adoptArtefact(
        id: string,
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId: string,
        visible: boolean = true
    ): Artefact {
        if (this.getArtefactById(id)) {
            throw new Error(`Consistency Check Failed: Duplicate artefact id '${id}' while loading drawing.`);
        }
        const match = /^a(\d+)$/.exec(id);
        if (match) {
            this.nextArtefactId = Math.max(this.nextArtefactId, parseInt(match[1], 10) + 1);
        }
        let art: Artefact;
        if (sortName === "Equality") {
            art = new EqualityArtefact(id, Object.values(dependencies), data, layerId, visible);
        } else {
            const sortDef = this.sortStore.getSort(sortName);
            if (!sortDef) {
                throw new Error(`Consistency Check Failed: Sort '${sortName}' is not defined.`);
            }
            // A slider absent from a persisted artefact (e.g. saved before the
            // sort declared it) falls back to its default rather than loading undefined.
            art = new Artefact(id, sortDef.name, { ...dependencies }, withSliderDefaults(sortDef, data), sortDef.drawFunction, layerId, visible);
        }
        this.artefacts.push(art);
        return art;
    }

    getArtefactById(id: string): Artefact | undefined {
        return this.artefacts.find(art => art.id === id);
    }

    moveArtefact(artefact: Artefact, delta: -1 | 1): void {
        const idx = this.artefacts.indexOf(artefact);
        if (idx === -1) {
            throw new Error("Consistency Check Failed: Artefact does not belong to drawing.");
        }
        let neighbourIdx = idx + delta;
        while (neighbourIdx >= 0 && neighbourIdx < this.artefacts.length) {
            const neighbour = this.artefacts[neighbourIdx];
            if (neighbour.sortName === artefact.sortName && neighbour.layerId === artefact.layerId) {
                if (Math.abs(neighbourIdx - idx) === 1) {
                    this.artefacts[idx] = neighbour;
                    this.artefacts[neighbourIdx] = artefact;
                } else {
                    this.artefacts.splice(idx, 1);
                    if (delta === -1) {
                        this.artefacts.splice(neighbourIdx + 1, 0, artefact);
                    } else {
                        this.artefacts.splice(neighbourIdx - 1, 0, artefact);
                    }
                }
                return;
            }
            neighbourIdx += delta;
        }
    }

    removeArtefact(target: Artefact): void {
        this.validatedMutation(() => {
            this.artefacts = this.artefacts.filter(art => !art.getSelfAndDependencies().has(target));
            // Remove any equality artefacts whose children count fell below 2
            this.artefacts = this.artefacts.filter(art => {
                if (art.sortName === "Equality") {
                    const children = artefactChildren(art);
                    return children.length >= 2;
                }
                return true;
            });
        });
    }

    removeEqualityChild(eq: Artefact, childToRemove: Artefact): void {
        if (eq.sortName !== "Equality") return;

        this.validatedMutation(() => {
            const currentChildren = artefactChildren(eq);
            const remaining = currentChildren.filter(c => c !== childToRemove);
            if (remaining.length < 2) {
                this.artefacts = this.artefacts.filter(art => art !== eq);
            } else {
                this.applyEqualityChildren(eq, remaining);
            }
            this.consolidateEqualities(eq.layerId);
        });
    }

    // Set the equalized children of an equality artefact, mirroring them into
    // its numeric-string dependency keys (matching EqualityArtefact semantics).
    private applyEqualityChildren(eq: Artefact, children: Artefact[]): void {
        if (eq instanceof EqualityArtefact) {
            eq.setChildren(children);
        } else {
            const newDeps: Record<string, Artefact> = {};
            children.forEach((child, idx) => {
                newDeps[`${idx}`] = child;
            });
            eq.dependencies = newDeps;
        }
    }

    // Merge any equality artefacts that share at least one child, restricted to
    // equalities living on the same layer. Each connected component collapses
    // into a single equality whose children are the ordered union of the
    // component's children. The surviving equality is the first member in
    // artefact order, unless `preferredSurvivors` names a member of the
    // component (so callers can keep a live reference to the equality they
    // just added/moved). Components whose union fails validation are left
    // unmerged rather than throwing.
    public consolidateEqualities(
        layerId?: string,
        preferredSurvivors?: ReadonlySet<Artefact>
    ): void {
        const eqs = this.artefacts.filter(art => art.sortName === "Equality" && (!layerId || art.layerId === layerId));
        if (eqs.length < 2) return;

        const byLayer = new Map<string, Artefact[]>();
        for (const eq of eqs) {
            const list = byLayer.get(eq.layerId);
            if (list) {
                list.push(eq);
            } else {
                byLayer.set(eq.layerId, [eq]);
            }
        }

        const removed = new Set<Artefact>();

        for (const [, list] of byLayer) {
            const n = list.length;
            const parent: number[] = Array.from({ length: n }, (_, i) => i);
            const find = (i: number): number => {
                while (parent[i] !== i) {
                    parent[i] = parent[parent[i]];
                    i = parent[i];
                }
                return i;
            };
            const union = (a: number, b: number): void => {
                const ra = find(a);
                const rb = find(b);
                if (ra !== rb) parent[ra] = rb;
            };

            const childrenLists = list.map(eq => artefactChildren(eq));
            for (let i = 0; i < n; i++) {
                const setI = new Set(childrenLists[i]);
                for (let j = i + 1; j < n; j++) {
                    if (childrenLists[j].some(c => setI.has(c))) {
                        union(i, j);
                    }
                }
            }

            const components = new Map<number, number[]>();
            for (let i = 0; i < n; i++) {
                const r = find(i);
                const comp = components.get(r);
                if (comp) {
                    comp.push(i);
                } else {
                    components.set(r, [i]);
                }
            }

            for (const [, members] of components) {
                if (members.length < 2) continue;

                const combined: Artefact[] = [];
                const seen = new Set<Artefact>();
                for (const mi of members) {
                    for (const child of childrenLists[mi]) {
                        if (!seen.has(child)) {
                            seen.add(child);
                            combined.push(child);
                        }
                    }
                }
                if (combined.length < 2) continue;

                const survivorIdx = members.find(i => preferredSurvivors?.has(list[i])) ?? members[0];
                try {
                    this.validateEqualityDependencies(combined, list[survivorIdx].layerId);
                } catch {
                    continue;
                }

                this.applyEqualityChildren(list[survivorIdx], combined);
                for (const mi of members) {
                    if (mi !== survivorIdx) removed.add(list[mi]);
                }
            }
        }

        if (removed.size > 0) {
            this.artefacts = this.artefacts.filter(art => !removed.has(art));
        }
    }

    private isFocused(artefact: Artefact): boolean {
        if (this.focusedLayerId === null) return true;
        return artefact.layerId === this.focusedLayerId;
    }

    public areDependenciesEqual(a1: Artefact, a2: Artefact): boolean {
        if (a1.sortName !== a2.sortName) {
            return false;
        }

        const keys1 = Object.keys(a1.dependencies);
        const keys2 = Object.keys(a2.dependencies);

        if (keys1.length !== keys2.length) {
            return false;
        }

        for (const k of keys1) {
            if (!Object.prototype.hasOwnProperty.call(a2.dependencies, k)) {
                return false;
            }
            if (a1.dependencies[k] !== a2.dependencies[k]) {
                return false;
            }
        }

        return true;
    }

    public areProvablyEqual(a: Artefact, b: Artefact): boolean {
        return this.areEqual(a, b, a.layerId) || this.areEqual(a, b, b.layerId);
    }

    public mergeArtefacts(a1: Artefact, a2: Artefact): Artefact {
        return this.validatedMutation(() => {
        if (!this.artefacts.includes(a1) || !this.artefacts.includes(a2)) {
            throw new Error("Consistency Check Failed: Both artefacts must exist in the drawing to be merged.");
        }
        if (a1 === a2) {
            throw new Error("Consistency Check Failed: Cannot merge an artefact with itself.");
        }
        if (!this.areDependenciesEqual(a1, a2)) {
            throw new Error("Consistency Check Failed: Cannot merge artefacts with different dependencies or sorts.");
        }

        // Layer hierarchy check: any artefact depending on a1 must allow a2's layerId in its ancestors
        const allowedForA2Layer = a2.layerId;
        for (const art of this.artefacts) {
            if (art === a1 || art === a2) continue;
            for (const depVal of Object.values(art.dependencies)) {
                if (depVal === a1) {
                    const artAllowed = this.getAncestors(art.layerId);
                    if (!artAllowed.has(allowedForA2Layer)) {
                        const a2LayerName = this.layers.get(allowedForA2Layer)?.name || allowedForA2Layer;
                        const artLayerName = this.layers.get(art.layerId)?.name || art.layerId;
                        throw new Error(`Consistency Check Failed: Merging would violate layer hierarchy. Artefact '${art.data.label || art.sortName}' (in layer '${artLayerName}') depends on this artefact, but target layer '${a2LayerName}' is not in its lower ancestor layers.`);
                    }
                }
            }
        }

        // Determine new label: concatenation of old labels separated by ", "
        const label1 = typeof a1.data.label === "string" ? a1.data.label.trim() : "";
        const label2 = typeof a2.data.label === "string" ? a2.data.label.trim() : "";

        let combinedLabel = "";
        if (label1 && label2) {
            combinedLabel = `${label1}, ${label2}`;
        } else if (label1) {
            combinedLabel = label1;
        } else if (label2) {
            combinedLabel = label2;
        }

        // Keep second artefact's datafields and set combined label
        if (combinedLabel) {
            a2.data.label = combinedLabel;
        } else {
            delete a2.data.label;
        }

        // Replace references to a1 with a2 in all artefacts
        for (const art of this.artefacts) {
            if (art === a1) continue;

            for (const [depKey, depVal] of Object.entries(art.dependencies)) {
                if (depVal === a1) {
                    art.dependencies[depKey] = a2;
                }
            }

            if (art.sortName === "Equality") {
                const currentChildren = artefactChildren(art);

                const updatedChildren = currentChildren.map(c => c === a1 ? a2 : c);
                const uniqueChildren = Array.from(new Set(updatedChildren));

                if (art instanceof EqualityArtefact) {
                    art.setChildren(uniqueChildren);
                } else {
                    const newDeps: Record<string, Artefact> = {};
                    uniqueChildren.forEach((child, idx) => {
                        newDeps[`${idx}`] = child;
                    });
                    art.dependencies = newDeps;
                }
            }
        }

        // Clean up any equality artefacts that now have fewer than 2 distinct children
        this.artefacts = this.artefacts.filter(art => {
            if (art.sortName === "Equality") {
                const children = artefactChildren(art);
                return children.length >= 2;
            }
            return true;
        });

        // Remove a1 from drawing
        this.artefacts = this.artefacts.filter(art => art !== a1);

        // Equalities referencing the merged artefact may now share a child
        this.consolidateEqualities();

        return a2;
        });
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
        for (const art of this.artefacts) {
            art.svgElement = null;
        }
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
