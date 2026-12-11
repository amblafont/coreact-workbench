import type { SortStore } from './sorts';
import type { Drawing } from './drawing.svelte.ts';
import {
    createDrawingStoreState,
    type DrawingStoreState
} from './drawingStore/state';
import {
    addDrawing,
    findDrawingEntry,
    getAllDrawings,
    getAllNames
} from './drawingStore/registry';
import * as flags from './drawingStore/flags';
import * as naming from './drawingStore/naming';
import * as ordering from './drawingStore/ordering';
import * as serialization from './drawingStore/serialization';
import * as snapshots from './drawingStore/snapshots';
import * as catalog from './drawingStore/catalog';
import type {
    DrawingStoreEntry,
    DrawingStoreSnapshotEntry,
    SavedDrawing
} from './drawingStore/types';
import type {
    StructureDefinition,
    StructureSubstructures,
    RuleInstanceRef,
    StructureSortDecl,
    StructureCatalog
} from './structures';

export type {
    LayerData,
    ArtefactData,
    SavedDrawing,
    DrawingStoreSnapshotEntry,
    DrawingStoreEntry
} from './drawingStore/types';

export type { StructureDefinition, StructureSubstructures, RuleInstanceRef, StructureSortDecl, StructureSubstructureDecl } from './structures';
export {
    substructureSortName,
    substructureRuleName,
    parseSubstructureSortName,
    parseCanonicalSortName,
    formatSortNameForStructure,
    formatRuleNameForStructure
} from './structures';

/**
 * Public facade over the drawing-store state and its feature modules. Every
 * method delegates to a free function that receives the shared reactive
 * `DrawingStoreState`, so the reactive maps stay owned by this instance while
 * the behaviour is split by concern under `./drawingStore/`.
 */
export class DrawingStore {
    private readonly state: DrawingStoreState = createDrawingStoreState();

    constructor() {}

    public checkIsRule(drawing: Drawing): { isRule: boolean; reason?: string } {
        return flags.checkIsRule(drawing);
    }

    public checkIsFirstOrder(drawing: Drawing): boolean {
        return flags.checkIsFirstOrder(drawing);
    }

    public addDrawing(name: string, drawing: Drawing, structureName: string): Drawing {
        return addDrawing(this.state, name, drawing, structureName);
    }

    public markAsRule(name: string, isRule: boolean): void {
        flags.markAsRule(this.state, name, isRule);
    }

    public markAsAxiom(name: string, isAxiom: boolean): void {
        flags.markAsAxiom(this.state, name, isAxiom);
    }

    public isAdditionalAssumption(name: string): boolean {
        return flags.isAdditionalAssumption(this.state, name);
    }

    public setAdditionalAssumption(name: string, isAssumption: boolean): void {
        flags.setAdditionalAssumption(this.state, name, isAssumption);
    }

    public toggleAdditionalAssumption(name: string): void {
        flags.toggleAdditionalAssumption(this.state, name);
    }

    public getAdditionalAssumptions(): Set<string> {
        return flags.getAdditionalAssumptions(this.state);
    }

    public setDrawingProved(name: string, proved: boolean): void {
        flags.setDrawingProved(this.state, name, proved);
    }

    public static drawingToSavedDrawing(name: string, drawing: Drawing): SavedDrawing {
        return serialization.drawingToSavedDrawing(name, drawing);
    }

    public static hydrateDrawing(savedDrawing: SavedDrawing, sortStore: SortStore): Drawing {
        return serialization.hydrateDrawing(savedDrawing, sortStore);
    }

    public static cloneDrawing(source: Drawing, sortStore: SortStore): Drawing {
        return serialization.cloneDrawing(source, sortStore);
    }

    public exportDrawingJSON(name: string): string {
        return serialization.exportDrawingJSON(this.state, name);
    }

    public exportDrawingsJSON(names?: string[]): string {
        return serialization.exportDrawingsJSON(this.state, names);
    }

    /** First name derived from `requestedName` not used in the store or reserved elsewhere. */
    public suggestUniqueName(requestedName: string, reservedNames: Iterable<string> = []): string {
        return naming.suggestUniqueName(this.state, requestedName, reservedNames);
    }

    public inspectDrawingImport(
        parsed: unknown,
        sortStore: SortStore,
        reservedNames: Iterable<string> = []
    ): {
        requestedName: string;
        suggestedName: string;
        collision: 'new' | 'duplicate' | 'dataOnly' | 'structural' | 'proofOnly';
        proofDiffers: boolean;
        traceDiffers: boolean;
        built: SavedDrawing;
        existing?: SavedDrawing;
    } {
        return serialization.inspectDrawingImport(this.state, parsed, sortStore, reservedNames);
    }

    public importSavedDrawingWithPolicy(
        parsed: unknown,
        sortStore: SortStore,
        resolveConflict: (name: string, existing: SavedDrawing, imported: SavedDrawing) => 'keepExisting' | 'keepImported'
    ): { name: string; requestedName: string; action: 'added' | 'renamed' | 'kept' | 'replaced' } {
        return serialization.importSavedDrawingWithPolicy(this.state, parsed, sortStore, resolveConflict);
    }

    public importSavedDrawingWithDecision(
        parsed: unknown,
        sortStore: SortStore,
        decision: { kind: 'add' | 'replace' | 'rename'; name?: string }
    ): { name: string; action: 'added' | 'replaced' | 'renamed' } {
        return serialization.importSavedDrawingWithDecision(this.state, parsed, sortStore, decision);
    }

    public importSavedDrawingWithProofChoice(
        parsed: unknown,
        sortStore: SortStore,
        useImported: boolean
    ): { name: string; action: 'replaced' } {
        return serialization.importSavedDrawingWithProofChoice(this.state, parsed, sortStore, useImported);
    }

    public getDrawing(name: string): DrawingStoreEntry | undefined {
        return findDrawingEntry(this.state, name);
    }

    public getAllDrawings(): DrawingStoreEntry[] {
        return getAllDrawings(this.state);
    }

    public getAllNames(): string[] {
        return getAllNames(this.state);
    }

    public instantiateRule(ref: RuleInstanceRef, sortStore: SortStore): Drawing | undefined {
        return catalog.instantiateRule(this.state, ref, sortStore);
    }

    public resolveRuleInstanceByName(name: string, sortStore: SortStore): Drawing | undefined {
        return catalog.resolveRuleInstanceByName(this.state, name, sortStore);
    }

    public getStructures(): StructureDefinition[] {
        return catalog.getStructures(this.state);
    }

    public getStructure(name: string): StructureDefinition | undefined {
        return catalog.getStructure(this.state, name);
    }

    public setStructure(
        nameOrDef: string | StructureDefinition,
        sortsOrSortStore?: StructureSortDecl[] | SortStore,
        substructures?: StructureSubstructures,
        sortStore?: SortStore
    ): "added" | "replaced" | "kept" {
        return catalog.setStructure(this.state, nameOrDef, sortsOrSortStore, substructures, sortStore);
    }

    public syncStructureSorts(sortStore: SortStore): void {
        catalog.syncStructureSorts(this.state, sortStore);
    }

    public getStructureCatalog(name: string): StructureCatalog | undefined {
        return catalog.getStructureCatalog(this.state, name);
    }

    public getStructureRuleNames(name: string, sortStore: SortStore): Set<string> {
        return catalog.getStructureRuleNames(this.state, name, sortStore);
    }

    public getStructureRuleInstances(name: string, sortStore: SortStore): Map<string, RuleInstanceRef> {
        return catalog.getStructureRuleInstances(this.state, name, sortStore);
    }

    public getStructureSortNames(name: string, sortStore: SortStore): Set<string> {
        return catalog.getStructureSortNames(this.state, name, sortStore);
    }

    public canMoveDrawing(name: string, delta: -1 | 1): boolean {
        return ordering.canMoveDrawing(this.state, name, delta);
    }

    public moveDrawing(name: string, delta: -1 | 1): void {
        ordering.moveDrawing(this.state, name, delta);
    }

    public renameDrawing(oldName: string, newName: string): Drawing {
        return ordering.renameDrawing(this.state, oldName, newName);
    }

    public deleteDrawing(name: string): boolean {
        return ordering.deleteDrawing(this.state, name);
    }

    public setDrawingParent(name: string, parentName: string): void {
        ordering.setDrawingParent(this.state, name, parentName);
    }

    public clear(): void {
        ordering.clear(this.state);
    }

    public snapshotDrawings(): DrawingStoreSnapshotEntry[] {
        return snapshots.snapshotDrawings(this.state);
    }

    public restoreDrawingsSnapshot(entries: DrawingStoreSnapshotEntry[], sortStore: SortStore): void {
        snapshots.restoreDrawingsSnapshot(this.state, entries, sortStore);
    }
}
