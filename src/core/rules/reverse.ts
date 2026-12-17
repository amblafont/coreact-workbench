import type { SortStore } from '../sorts';
import { artefactChildren, processWhenReady } from '../artefact.svelte.ts';
import type { Artefact } from '../artefact.svelte.ts';
import { Drawing } from '../drawing.svelte.ts';

export interface ReverseRule {
    premiseName: string;
    drawing: Drawing;
}

export function generateReverseRules(rule: Drawing, createDrawing: (sortStore: SortStore) => Drawing): ReverseRule[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Generating reverse rules requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length < 2) {
        throw new Error("Consistency Check Failed: Generating reverse rules requires the rule to be second-order (at least two child layers of root).");
    }

    const conclusion = childLayers.find(child => {
        return layers.filter(l => l.parentId === child.id).length === 0;
    });
    if (!conclusion) {
        throw new Error("Consistency Check Failed: Second-order rule must have exactly one child layer of the root without children.");
    }

    const premiseLayers = childLayers.filter(child => child !== conclusion);
    const results: ReverseRule[] = [];

    for (const premise of premiseLayers) {
        const childOfPremise = layers.filter(l => l.parentId === premise.id)[0];
        if (!childOfPremise) {
            throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' has no child layer.`);
        }

        const derived = createDrawing(rule.sortStore);
        const derivedRootId = "root";
        const origToCopy = new Map<Artefact, Artefact>();

        const rootArts = rule.getArtefacts()
            .filter(a => a.layerId === ruleRoot.id && a.sortName !== "Equality");
        processWhenReady(
            rootArts,
            a => Object.values(a.dependencies).every(dep =>
                dep.layerId === ruleRoot.id && origToCopy.has(dep)
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                // Equalities are added after the artefacts; validate at the end.
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve root artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const rootEqualities = rule.getArtefacts()
            .filter(a => a.layerId === ruleRoot.id && a.sortName === "Equality");
        for (const eq of rootEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        const conclusionArts = rule.getArtefacts()
            .filter(a => a.layerId === conclusion.id && a.sortName !== "Equality");
        processWhenReady(
            conclusionArts,
            a => Object.values(a.dependencies).every(dep =>
                ((dep.layerId === ruleRoot.id || dep.layerId === conclusion.id) && origToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve conclusion artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const conclusionEqualities = rule.getArtefacts()
            .filter(a => a.layerId === conclusion.id && a.sortName === "Equality");
        for (const eq of conclusionEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        const premiseArts = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName !== "Equality");
        processWhenReady(
            premiseArts,
            a => Object.values(a.dependencies).every(dep =>
                ((dep.layerId === ruleRoot.id || dep.layerId === premise.id) && origToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve premise artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const premiseEqualities = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName === "Equality");
        for (const eq of premiseEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        derived.addLayer(childOfPremise.id, childOfPremise.name, derivedRootId, childOfPremise.color, childOfPremise.colorEnabled);

        const goalArts = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName !== "Equality");
        const goalToCopy = new Map<Artefact, Artefact>();
        processWhenReady(
            goalArts,
            a => Object.values(a.dependencies).every(dep =>
                (origToCopy.has(dep)) ||
                (dep.layerId === childOfPremise.id && goalToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (origToCopy.has(dep)) {
                        copiedDeps[key] = origToCopy.get(dep)!;
                    } else {
                        copiedDeps[key] = goalToCopy.get(dep)!;
                    }
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), childOfPremise.id, false);
                goalToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve goal artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const goalEqualities = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName === "Equality");
        for (const eq of goalEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => {
                    if (origToCopy.has(c)) return origToCopy.get(c);
                    if (goalToCopy.has(c)) return goalToCopy.get(c);
                    return undefined;
                })
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, childOfPremise.id, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        // All artefacts and equalities are now present: verify sort equations
        // that depend on equalities created after their artefacts.
        derived.validateDrawingEquations();
        derived.setIsRule(true);
        results.push({ premiseName: premise.name, drawing: derived });
    }

    return results;
}

export function reverseRuleEntryName(ruleName: string, premiseName: string): string {
    return `${ruleName} > ${premiseName} (reverse)`;
}

/**
 * Names of the premise layers a reversible second-order rule would generate a
 * reverse rule for, read directly off the layer structure. Cheap: unlike
 * `generateFirstOrderReverseRules`, it never copies artefacts, so it is safe
 * to call on every keystroke of the rule-name filter.
 */
export function reversiblePremiseLayerNames(rule: Drawing): string[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    const conclusion = childLayers.find(child => layers.filter(l => l.parentId === child.id).length === 0);
    if (!conclusion) {
        return [];
    }
    return childLayers.filter(child => child !== conclusion).map(child => child.name);
}

export type { ReverseRule } from './rules/reverse';

/**
 * Validate and generate the reverse rules of a reversible second-order rule,
 * using a real `Drawing` for each derived premise drawing.
 */
export function generateFirstOrderReverseRules(rule: Drawing): ReverseRule[] {
    return generateReverseRules(rule, sortStore => new Drawing(sortStore));
}
