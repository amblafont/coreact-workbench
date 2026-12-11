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

export function isAdditionalAssumption(state: DrawingStoreState, name: string): boolean {
    if (state.additionalAssumptions.has(name)) return true;
    const entry = findDrawingEntry(state, name);
    return entry ? state.additionalAssumptions.has(entry.name) : false;
}

export function setAdditionalAssumption(state: DrawingStoreState, name: string, isAssumption: boolean): void {
    const entry = findDrawingEntry(state, name);
    const actualName = entry ? entry.name : name;
    if (isAssumption) {
        if (entry && !entry.drawing.isRule) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' cannot be an additional assumption: it is not a rule.`);
        }
        state.additionalAssumptions.add(actualName);
        state.additionalAssumptions.add(name);
    } else {
        state.additionalAssumptions.delete(actualName);
        state.additionalAssumptions.delete(name);
    }
}

export function toggleAdditionalAssumption(state: DrawingStoreState, name: string): void {
    if (state.additionalAssumptions.has(name)) {
        state.additionalAssumptions.delete(name);
    } else {
        setAdditionalAssumption(state, name, true);
    }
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
