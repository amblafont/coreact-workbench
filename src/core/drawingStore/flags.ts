import type { Drawing } from '../drawing.svelte.ts';
import { findDrawingEntry } from './registry';
import { firstOrderFromLayers, type DrawingStoreState } from './state';

export function checkIsRule(drawing: Drawing): { isRule: boolean; reason?: string } {
    return drawing.checkRuleConditions();
}

export function checkIsFirstOrder(drawing: Drawing): boolean {
    if (!drawing.isRule) {
        return false;
    }
    if (!checkIsRule(drawing).isRule) {
        return false;
    }
    return firstOrderFromLayers(drawing.getAllLayers());
}

export function markAsRule(state: DrawingStoreState, name: string, isRule: boolean): void {
    const drawing = state.drawings.get(name);
    if (!drawing) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
    }
    drawing.setIsRule(isRule);
    if (!isRule) {
        state.additionalAssumptions.delete(name);
    }
}

export function markAsAxiom(state: DrawingStoreState, name: string, isAxiom: boolean): void {
    const drawing = state.drawings.get(name);
    if (!drawing) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
    }
    drawing.setIsAxiom(isAxiom);
    if (isAxiom) {
        state.additionalAssumptions.delete(name);
    }
}

/**
 * Resolve a user-facing drawing name to its additional-assumption key.
 *
 * Stored drawings are keyed by their store name. Virtual substructure instances
 * keep their fully qualified canonical name even though the same name may end
 * with the local name of their source drawing.
 */
function additionalAssumptionKey(state: DrawingStoreState, name: string): string {
    const entry = findDrawingEntry(state, name);
    if (!entry) return name;
    const localName = entry.localName ?? entry.name;
    const ownAliases = [
        entry.name,
        localName,
        `${entry.structureName}.${localName}`
    ];
    return ownAliases.includes(name) ? entry.name : name;
}

export function isAdditionalAssumption(state: DrawingStoreState, name: string): boolean {
    return state.additionalAssumptions.has(additionalAssumptionKey(state, name));
}

export function setAdditionalAssumption(state: DrawingStoreState, name: string, isAssumption: boolean): void {
    const entry = findDrawingEntry(state, name);
    const key = additionalAssumptionKey(state, name);
    if (isAssumption) {
        if (entry && !entry.drawing.isRule) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' cannot be an additional assumption: it is not a rule.`);
        }
        state.additionalAssumptions.add(key);
    } else {
        state.additionalAssumptions.delete(key);
    }
}

export function toggleAdditionalAssumption(state: DrawingStoreState, name: string): void {
    setAdditionalAssumption(state, name, !isAdditionalAssumption(state, name));
}

export function getAdditionalAssumptions(state: DrawingStoreState): Set<string> {
    return new Set(state.additionalAssumptions);
}

export function setDrawingProved(state: DrawingStoreState, name: string, proved: boolean): void {
    if (!state.drawings.has(name)) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
    }
    state.proved.set(name, proved);
}
