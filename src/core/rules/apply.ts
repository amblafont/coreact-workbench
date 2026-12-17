import { artefactChildren, processWhenReady } from '../artefact.svelte.ts';
import type { Artefact, Layer } from '../artefact.svelte.ts';
import { isChainPath, createChainPath, flattenChainPath } from '../chainPaths';
import { Drawing } from '../drawing.svelte.ts';
import { resolveMatchedDependency, resolveHostRootId } from './shared';
import type { RuleApplication, DerivedRule, SecondOrderRuleNames, SecondOrderRuleApplicationResult } from './types';

function mapHostImageToDerived(img: Artefact, origToCopy: Map<Artefact, Artefact>): Artefact | undefined {
    if (isChainPath(img)) {
        const elements: Artefact[] = [];
        for (const element of flattenChainPath(img)) {
            const copy = origToCopy.get(element);
            if (!copy) return undefined;
            elements.push(copy);
        }
        try {
            return createChainPath(elements, img.chainMeta);
        } catch {
            return undefined;
        }
    }
    return origToCopy.get(img);
}

export function applyRuleConclusion(rule: Drawing, host: Drawing, application: RuleApplication, childLayer: Layer): { artefacts: Artefact[]; created: Map<Artefact, Artefact> } {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];

    const childArts = rule.getArtefacts()
        .filter(a => a.layerId === childLayer.id && a.sortName !== "Equality");

    const match = application.matchedArtefacts;

    // Build label substitution map: rule root artefact label -> host artefact label
    const labelMap = new Map<string, string>();
    for (const [ruleArt, hostArt] of match) {
        const rl = typeof ruleArt.data.label === "string" ? ruleArt.data.label : "";
        const hl = typeof hostArt.data.label === "string" ? hostArt.data.label : "";
        if (rl) labelMap.set(rl, hl);
    }

    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const substituteLabel = (label: string): string => {
        if (labelMap.size === 0 || !label.includes("$")) return label;
        const sorted = [...labelMap.keys()].sort((a, b) => b.length - a.length);
        const pattern = sorted.map(k => `\\$${escapeRegExp(k)}`).join("|");
        return label.replace(new RegExp(pattern, "g"), m => labelMap.get(m.slice(1)) ?? m);
    };

    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);
    if (hostRoots.length === 0) {
        throw new Error("Consistency Check Failed: Host drawing has no root layer to add artefacts to.");
    }

    const hostRootId = resolveHostRootId(ruleRoot, childArts, match, hostRoots);

    const created = new Map<Artefact, Artefact>();
    const result: Artefact[] = [];

    const lookupDep = (dep: Artefact): Artefact | undefined => {
        if (dep.layerId === ruleRoot.id) return resolveMatchedDependency(dep, d => match.get(d));
        if (dep.layerId === childLayer.id) return resolveMatchedDependency(dep, d => created.get(d));
        return undefined;
    };

    processWhenReady(
        childArts,
        a => Object.values(a.dependencies).every(dep => lookupDep(dep) !== undefined),
        a => {
            const newDeps: Record<string, Artefact> = {};
            for (const [key, dep] of Object.entries(a.dependencies)) {
                const resolved = lookupDep(dep);
                if (!resolved) {
                    throw new Error(`Consistency Check Failed: No match found for rule artefact '${dep.data.label || dep.sortName}'.`);
                }
                newDeps[key] = resolved;
            }

            const copiedData = JSON.parse(JSON.stringify(a.data));
            if (typeof copiedData.label === "string") {
                copiedData.label = substituteLabel(copiedData.label);
            }
            // Equalities that justify the conclusion's sort equations may be
            // created later in this pass; validate once they are all in place.
            const newArt = host.newArtefact(a.sortName, newDeps, copiedData, hostRootId, false);
            created.set(a, newArt);
            result.push(newArt);
        },
        remaining => {
            const unresolved = remaining[0];
            const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
            throw new Error(`Consistency Check Failed: Cannot resolve dependencies when applying rule (artefact '${label}').`);
        }
    );

    // Re-create the rule's child-layer equalities in the host drawing (without validation)
    const childEqualities = rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && a.layerId === childLayer.id);

    for (const eq of childEqualities) {
        const resolvedChildren: Artefact[] = [];
        for (const child of artefactChildren(eq)) {
            const resolved = lookupDep(child);
            if (!resolved) {
                throw new Error(`Consistency Check Failed: No match found for rule equality child '${child.data.label || child.sortName}'.`);
            }
            resolvedChildren.push(resolved);
        }

        const uniqueChildren = Array.from(new Set(resolvedChildren));
        if (uniqueChildren.some(c => host.sortStore.getSort(c.sortName)?.chain !== undefined || isChainPath(c))) {
            throw new Error(`Consistency Check Failed: Equalities involving chain artefacts or chain paths are disallowed.`);
        }
        if (uniqueChildren.length >= 2) {
            const eqData = JSON.parse(JSON.stringify(eq.data));
            if (typeof eqData.label === "string") {
                eqData.label = substituteLabel(eqData.label);
            }
            const newEq = host.addEqualityArtefactUnchecked(uniqueChildren, hostRootId, eqData);
            created.set(eq, newEq);
            result.push(newEq);
        }
    }

    host.validateDrawingEquations();
    return { artefacts: result, created };
}

export function applyFirstOrderRule(rule: Drawing, host: Drawing, application: RuleApplication): { artefacts: Artefact[]; created: Map<Artefact, Artefact> } {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be applied.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a first-order rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a first-order rule requires the rule's root layer to have exactly one child layer.");
    }
    const childLayer = childLayers[0];

    return applyRuleConclusion(rule, host, application, childLayer);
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

export function applySecondOrderRule(rule: Drawing, host: Drawing, application: RuleApplication, names?: SecondOrderRuleNames): SecondOrderRuleApplicationResult {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be applied.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a second-order rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length < 2) {
        throw new Error("Consistency Check Failed: Applying a second-order rule requires the rule's root layer to have at least two child layers.");
    }

    // The conclusion is the unique child of the root layer that has no children of its own
    const conclusion = childLayers.find(child => {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        return childrenOfChild.length === 0;
    });
    if (!conclusion) {
        throw new Error("Consistency Check Failed: A second-order rule requires exactly one child layer of the root layer without children.");
    }

    // The premise layers are the other depth-2 child layers; each has at most one child layer (rule condition 4)
    const premiseLayers = childLayers.filter(child => child !== conclusion);

    // Step 1: apply the rule as if it were first-order, ignoring the other child layers of depth 2
    const { artefacts: hostArtefacts, created } = applyRuleConclusion(rule, host, application, conclusion);
    // The conclusion is merged into the host root; it must NOT be carried over
    // into the derived drawings created for each premise layer.
    const conclusionCreated = new Set<Artefact>(hostArtefacts);

    // Step 2: for each other child layer A with child layer B, create a new drawing
    const match = application.matchedArtefacts;
    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);
    if (hostRoots.length === 0) {
        throw new Error("Consistency Check Failed: Host drawing has no root layer to add artefacts to.");
    }

    const derivedRules: DerivedRule[] = [];

    for (const premise of premiseLayers) {
        const premiseArts = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName !== "Equality");

        const hostRootId = resolveHostRootId(ruleRoot, premiseArts, match, hostRoots);

        const derived = new Drawing(rule.sortStore);
        const derivedRootId = "root";

        // Copy the host root layer's artefacts into the derived drawing (standalone snapshot)
        const origToCopy = new Map<Artefact, Artefact>();
        const hostRootArts = host.getArtefacts()
            .filter(a => a.layerId === hostRootId && a.sortName !== "Equality" && !conclusionCreated.has(a));

        processWhenReady(
            hostRootArts,
            a => Object.values(a.dependencies).every(dep =>
                dep.layerId !== hostRootId || origToCopy.has(dep)
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const copy = origToCopy.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for host root artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    copiedDeps[key] = copy;
                }
                // Validate after all equalities of this drawing are instantiated.
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            () => {
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when copying host root artefacts for derived rule '${premise.name}'.`);
            }
        );

        const hostRootEqualities = host.getArtefacts()
            .filter(a => a.layerId === hostRootId && a.sortName === "Equality" && !conclusionCreated.has(a));
        for (const eq of hostRootEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        // Instantiate the premise layer A's artefacts in the derived root layer
        const aCreated = new Map<Artefact, Artefact>();
        const lookupPremiseDep = (dep: Artefact): Artefact | undefined => {
            if (dep.layerId === ruleRoot.id) {
                const resolved = resolveMatchedDependency(dep, d => match.get(d));
                return resolved ? mapHostImageToDerived(resolved, origToCopy) : undefined;
            }
            if (dep.layerId === premise.id) return resolveMatchedDependency(dep, d => aCreated.get(d));
            return undefined;
        };
        processWhenReady(
            premiseArts,
            a => Object.values(a.dependencies).every(dep => lookupPremiseDep(dep) !== undefined),
            a => {
                const newDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const resolved = lookupPremiseDep(dep);
                    if (!resolved) {
                        throw new Error(`Consistency Check Failed: No copy found for matched rule artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    newDeps[key] = resolved;
                }
                const newArt = derived.newArtefact(a.sortName, newDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                aCreated.set(a, newArt);
            },
            remaining => {
                const unresolved = remaining[0];
                const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when instantiating premise layer '${premise.name}' (artefact '${label}').`);
            }
        );

        const premiseEqualities = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName === "Equality");
        for (const eq of premiseEqualities) {
            const resolvedChildren: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                const resolved = lookupPremiseDep(child);
                if (!resolved) {
                    throw new Error(`Consistency Check Failed: No copy found for matched rule equality child '${child.data.label || child.sortName}'.`);
                }
                resolvedChildren.push(resolved);
            }
            const uniqueChildren = Array.from(new Set(resolvedChildren));
            if (uniqueChildren.length >= 2) {
                const newEq = derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
                aCreated.set(eq, newEq);
            }
        }

        // The child layer B of the premise layer A (at most one, by rule condition 4)
        const childOfPremise = rule.getAllLayers().filter(l => l.parentId === premise.id)[0];
        if (!childOfPremise) {
            throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' has no child layer.`);
        }

        derived.addLayer(childOfPremise.id, "Goal", derivedRootId, childOfPremise.color, childOfPremise.colorEnabled);

        // Copy the child layer B's artefacts, adapted to this parent
        const bArts = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName !== "Equality");
        const bCreated = new Map<Artefact, Artefact>();
        const lookupChildDep = (dep: Artefact): Artefact | undefined => {
            if (dep.layerId === ruleRoot.id) {
                const resolved = resolveMatchedDependency(dep, d => match.get(d));
                return resolved ? mapHostImageToDerived(resolved, origToCopy) : undefined;
            }
            if (dep.layerId === premise.id) return resolveMatchedDependency(dep, d => aCreated.get(d));
            if (dep.layerId === childOfPremise.id) return resolveMatchedDependency(dep, d => bCreated.get(d));
            return undefined;
        };
        processWhenReady(
            bArts,
            a => Object.values(a.dependencies).every(dep => lookupChildDep(dep) !== undefined),
            a => {
                const newDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const resolved = lookupChildDep(dep);
                    if (!resolved) {
                        throw new Error(`Consistency Check Failed: No copy found for matched rule artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    newDeps[key] = resolved;
                }
                const newArt = derived.newArtefact(a.sortName, newDeps, JSON.parse(JSON.stringify(a.data)), childOfPremise.id, false);
                bCreated.set(a, newArt);
            },
            remaining => {
                const unresolved = remaining[0];
                const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when copying child layer '${childOfPremise.name}' (artefact '${label}').`);
            }
        );

        const childEqualities = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName === "Equality");
        for (const eq of childEqualities) {
            const resolvedChildren: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                const resolved = lookupChildDep(child);
                if (!resolved) {
                    throw new Error(`Consistency Check Failed: No copy found for matched rule equality child '${child.data.label || child.sortName}'.`);
                }
                resolvedChildren.push(resolved);
            }
            const uniqueChildren = Array.from(new Set(resolvedChildren));
            if (uniqueChildren.length >= 2) {
                const newEq = derived.addEqualityArtefactUnchecked(uniqueChildren, childOfPremise.id, JSON.parse(JSON.stringify(eq.data)));
                bCreated.set(eq, newEq);
            }
        }

        // Every equality is in place; check the sort equations of the whole
        // derived drawing, including artefacts created before their justifying
        // equalities above.
        derived.validateDrawingEquations();

        const derivedName = names
            ? `${names.hostName} > ${names.ruleName} > ${premise.name}`
            : premise.name;
        const derivedCreated = new Map<Artefact, Artefact>([...aCreated, ...bCreated]);
        derivedRules.push({ name: derivedName, drawing: derived, created: derivedCreated });
    }

    return { hostArtefacts, hostCreated: created, derivedRules };
}
