import { SvelteMap } from 'svelte/reactivity';
import { normalizeProofTrace, proofTracesEqual } from '../proof_trace';
import type { ProofTrace } from '../proof_trace';
import { normalizeSortRemap, remapSortName } from './sorts';
import type { SortStore } from './sorts';
import { processWhenReady } from './artefact.svelte.ts';
import type { Artefact } from './artefact.svelte.ts';
import { Drawing, checkRuleStructure, reversibleNonConclusionSortNames } from './drawing.svelte.ts';

export interface LayerData {
    id: string;
    name: string;
    parentId: string | null;
    color: string;
    colorEnabled: boolean;
    visible?: boolean;
}

export interface ArtefactData {
    id: string;
    sortName: string;
    layerId: string;
    dependencies: Record<string, string>;
    data: Record<string, any>;
    visible?: boolean;
}

export interface SavedDrawing {
    name: string;
    layers: LayerData[];
    artefacts: ArtefactData[];
    isRule: boolean;
    isFirstOrder: boolean;
    isReversible: boolean;
    parentName?: string;
    proved?: boolean;
    rocqProof?: string;
    proofTrace?: ProofTrace;
}

/**
 * A remapped rule inside a structure. The rule is resolved on demand from a
 * stored drawing; no copy is persisted in the drawing store.
 */
export interface StructureRuleCopy {
    copyOf: string;
    remap: Record<string, string>;
}

/** A structure rule: a stored rule name, or a remapped virtual copy. */
export type StructureRuleRef = string | StructureRuleCopy;

/** A concrete rule instance available inside a structure. */
export interface RuleInstanceRef {
    /** Internal, deterministic name used by matching, traces and export. */
    name: string;
    /** Name shown in the UI (the source rule's name for a copy). */
    displayName: string;
    /** Stored drawing this instance is resolved from. */
    sourceName: string;
    /** Sort remap for a virtual copy; absent for a stored rule. */
    remap?: Record<string, string>;
}

/**
 * A named algebraic structure. Only its axioms are stored; rules that are
 * provable from them are derived on demand from their proof traces.
 */
export interface StructureDefinition {
    name: string;
    /** Axioms of the structure, including any virtual remapped copies. */
    rules: StructureRuleRef[];
}

/** Canonical key for a structure rule reference, used for deduplication. */
export function structureRuleRefKey(ref: StructureRuleRef): string {
    if (typeof ref === "string") return ref;
    const remap = normalizeSortRemap(ref.remap);
    return `${ref.copyOf}${JSON.stringify(remap)}`;
}

/**
 * Deterministic internal name of a remapped rule instance. The source name is
 * kept as a prefix so the rule-name filter still matches it, and the remap is
 * canonical so imports, traces and exports agree.
 */
export function ruleCopyName(sourceName: string, remap: Record<string, string>): string {
    const normalized = normalizeSortRemap(remap);
    const entries = Object.entries(normalized);
    if (entries.length === 0) return sourceName;
    return `${sourceName} [${entries.map(([from, to]) => `${from}→${to}`).join(", ")}]`;
}

/** Normalize a structure rule reference and reject malformed copies. */
export function normalizeStructureRuleRef(ref: StructureRuleRef): StructureRuleRef {
    if (typeof ref === "string") {
        const trimmed = ref.trim();
        if (!trimmed) {
            throw new Error("Consistency Check Failed: Structure rule names cannot be empty.");
        }
        return trimmed;
    }
    if (!ref || typeof ref !== "object") {
        throw new Error("Consistency Check Failed: Structure rules must be strings or { copyOf, remap } objects.");
    }
    if (typeof ref.copyOf !== "string" || !ref.copyOf.trim()) {
        throw new Error("Consistency Check Failed: A structure rule copy must name its source rule in 'copyOf'.");
    }
    const remap = normalizeSortRemap(ref.remap ?? {});
    if (Object.keys(remap).length === 0) {
        return ref.copyOf.trim();
    }
    return { copyOf: ref.copyOf.trim(), remap };
}

/** A resumable copy of one drawing-store entry, used by proof undo. */
export interface DrawingStoreSnapshotEntry {
    name: string;
    saved: SavedDrawing;
    parentName?: string;
    proved: boolean;
}

export interface DrawingStoreEntry {
    name: string;
    drawing: Drawing;
    parentName?: string;
    proved: boolean;
}

export class DrawingStore {
    private drawings = new SvelteMap<string, Drawing>();
    private meta = new SvelteMap<string, { parentName?: string }>();
    private proved = new SvelteMap<string, boolean>();
    private structures = new SvelteMap<string, StructureDefinition>();

    public checkIsRule(drawing: Drawing): { isRule: boolean; reason?: string } {
        return drawing.checkRuleConditions();
    }

    private static firstOrderFromLayers(layers: Array<{ id: string; parentId: string | null }>): boolean {
        const rootLayers = layers.filter(l => l.parentId === null);
        if (rootLayers.length !== 1) {
            return false;
        }
        const root = rootLayers[0];
        const rootChildren = layers.filter(l => l.parentId === root.id);
        return rootChildren.length === 1;
    }

    public checkIsFirstOrder(drawing: Drawing): boolean {
        if (!drawing.isRule) {
            return false;
        }
        if (!this.checkIsRule(drawing).isRule) {
            return false;
        }
        return DrawingStore.firstOrderFromLayers(drawing.getAllLayers());
    }

    public addDrawing(name: string, drawing: Drawing): Drawing {
        if (!name || !name.trim()) {
            throw new Error("Consistency Check Failed: Drawing name cannot be empty.");
        }
        const trimmedName = name.trim();
        if (this.drawings.has(trimmedName)) {
            throw new Error(`Consistency Check Failed: A drawing named '${trimmedName}' already exists.`);
        }
        if (drawing.isRule) {
            const ruleCheck = this.checkIsRule(drawing);
            if (!ruleCheck.isRule) {
                throw new Error(`Consistency Check Failed: Drawing '${trimmedName}' is marked as a rule but does not satisfy rule conditions: ${ruleCheck.reason}`);
            }
        }
        this.drawings.set(trimmedName, drawing);
        return drawing;
    }

    public markAsRule(name: string, isRule: boolean): void {
        const drawing = this.drawings.get(name);
        if (!drawing) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        drawing.setIsRule(isRule);
    }

    public setDrawingProved(name: string, proved: boolean): void {
        if (!this.drawings.has(name)) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        this.proved.set(name, proved);
    }

    public static drawingToSavedDrawing(name: string, drawing: Drawing): SavedDrawing {
        const trimmedName = (name || "Drawing").trim() || "Drawing";
        const markedAsRule = drawing.isRule;

        const artefacts = drawing.getArtefacts();

        const layersData: LayerData[] = drawing.getAllLayers().map(l => ({
            id: l.id,
            name: l.name,
            parentId: l.parentId,
            color: l.color,
            colorEnabled: l.colorEnabled,
            visible: l.visible
        }));

        const artefactsData: ArtefactData[] = artefacts.map(art => {
            const serializedDeps: Record<string, string> = {};
            for (const [key, val] of Object.entries(art.dependencies)) {
                if (val) {
                    serializedDeps[key] = val.id;
                }
            }

            return {
                id: art.id,
                sortName: art.sortName,
                layerId: art.layerId,
                dependencies: serializedDeps,
                data: JSON.parse(JSON.stringify(art.data)),
                visible: art.visible
            };
        });

        return {
            name: trimmedName,
            layers: layersData,
            artefacts: artefactsData,
            isRule: markedAsRule,
            isFirstOrder: markedAsRule && DrawingStore.firstOrderFromLayers(layersData),
            isReversible: drawing.isReversible,
            rocqProof: drawing.rocqProof ?? undefined,
            proofTrace: drawing.proofTrace ?? undefined
        };
    }

    public static hydrateDrawing(savedDrawing: SavedDrawing, sortStore: SortStore): Drawing {
        const drawing = new Drawing(sortStore);
        drawing.clear(false);

        processWhenReady(
            savedDrawing.layers,
            lData => lData.parentId === null || drawing.getLayer(lData.parentId) !== undefined,
            lData => {
                drawing.addLayer(lData.id, lData.name, lData.parentId, lData.color, lData.colorEnabled, lData.visible ?? true);
            },
            () => {
                throw new Error(`Consistency Check Failed: Could not restore layer hierarchy for drawing '${savedDrawing.name}'.`);
            }
        );

        const createdArtefacts = new Map<string, Artefact>();

        const resolveDeps = (artData: ArtefactData): Record<string, Artefact> | null => {
            const resolvedDeps: Record<string, Artefact> = {};
            for (const [depKey, depVal] of Object.entries(artData.dependencies)) {
                if (!createdArtefacts.has(depVal)) {
                    return null;
                }
                resolvedDeps[depKey] = createdArtefacts.get(depVal)!;
            }
            return resolvedDeps;
        };

        processWhenReady(
            savedDrawing.artefacts,
            artData => resolveDeps(artData) !== null,
            artData => {
                createdArtefacts.set(artData.id, drawing.adoptArtefact(
                    artData.id,
                    artData.sortName,
                    resolveDeps(artData)!,
                    artData.data,
                    artData.layerId,
                    artData.visible ?? true
                ));
            },
            () => {
                throw new Error(`Consistency Check Failed: Could not resolve dependencies for drawing '${savedDrawing.name}'.`);
            }
        );

        // Saved artefacts are adopted directly so dependency order need not
        // match equation order; validate once the whole drawing exists.
        drawing.validateDrawingEquations();
        drawing.setIsRule(savedDrawing.isRule);
        drawing.setIsReversible(savedDrawing.isReversible);
        drawing.setRocqProof(savedDrawing.rocqProof ?? null);
        drawing.setProofTrace(savedDrawing.proofTrace ?? null);
        return drawing;
    }

    public static cloneDrawing(source: Drawing, sortStore: SortStore): Drawing {
        return DrawingStore.hydrateDrawing(DrawingStore.drawingToSavedDrawing("Clone", source), sortStore);
    }

    public exportDrawingJSON(name: string): string {
        const drawing = this.drawings.get(name);
        if (!drawing) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        const saved = DrawingStore.drawingToSavedDrawing(name, drawing);
        const parentName = this.meta.get(name)?.parentName;
        if (parentName) {
            saved.parentName = parentName;
        }
        if (this.proved.has(name)) {
            saved.proved = this.proved.get(name)!;
        }
        return JSON.stringify(saved, null, 2);
    }

    public exportDrawingsJSON(names?: string[]): string {
        let drawings: SavedDrawing[];
        if (names) {
            drawings = names.map(name => {
                const drawing = this.drawings.get(name);
                if (!drawing) {
                    throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
                }
                const saved = DrawingStore.drawingToSavedDrawing(name, drawing);
                const parentName = this.meta.get(name)?.parentName;
                if (parentName) {
                    saved.parentName = parentName;
                }
                if (this.proved.has(name)) {
                    saved.proved = this.proved.get(name)!;
                }
                return saved;
            });
        } else {
            drawings = Array.from(this.drawings.keys()).map(name => {
                const saved = DrawingStore.drawingToSavedDrawing(name, this.drawings.get(name)!);
                const parentName = this.meta.get(name)?.parentName;
                if (parentName) {
                    saved.parentName = parentName;
                }
                if (this.proved.has(name)) {
                    saved.proved = this.proved.get(name)!;
                }
                return saved;
            });
        }
        return JSON.stringify({ drawings }, null, 2);
    }

    private static parseImportJSON(jsonString: string): unknown {
        let parsed: unknown;
        try {
            parsed = JSON.parse(jsonString);
        } catch (err) {
            throw new Error(`Consistency Check Failed: Invalid JSON format: ${(err as Error).message}`);
        }
        return parsed;
    }

    private static validateAndBuildDrawing(parsed: unknown): SavedDrawing {
        if (!parsed || typeof parsed !== "object") {
            throw new Error("Consistency Check Failed: Invalid JSON structure for drawing.");
        }
        const p = parsed as Record<string, unknown>;

        if (!p.name || typeof p.name !== "string" || !p.name.trim()) {
            throw new Error("Consistency Check Failed: Missing or invalid 'name' attribute in imported drawing.");
        }

        if (!Array.isArray(p.layers)) {
            throw new Error("Consistency Check Failed: Missing or invalid 'layers' array in imported drawing.");
        }

        if (!Array.isArray(p.artefacts)) {
            throw new Error("Consistency Check Failed: Missing or invalid 'artefacts' array in imported drawing.");
        }

        const trimmedName = p.name.trim();

        for (const layer of p.layers) {
            if (!layer || typeof layer.id !== "string" || typeof layer.name !== "string") {
                throw new Error("Consistency Check Failed: Invalid layer structure in imported drawing.");
            }
        }

        for (const art of p.artefacts) {
            if (!art || typeof art.id !== "string" || typeof art.sortName !== "string" || typeof art.layerId !== "string" || !art.dependencies || typeof art.dependencies !== "object" || !art.data || typeof art.data !== "object") {
                throw new Error("Consistency Check Failed: Invalid artefact structure in imported drawing.");
            }
        }

        const markedAsRule = !!p.isRule;

        if (markedAsRule) {
            const check = checkRuleStructure(p.layers);
            if (!check.isRule) {
                throw new Error(`Consistency Check Failed: Imported drawing '${trimmedName}' is marked as a rule but does not satisfy rule conditions: ${check.reason}`);
            }
        }

        return {
            name: trimmedName,
            // Older archives omit `visible`; hydration treats a missing flag as
            // visible, so normalize here too or canonical comparisons would
            // mistake such drawings for structurally different ones.
            layers: (p.layers as LayerData[]).map(layer => ({
                ...layer,
                visible: layer.visible ?? true
            })),
            artefacts: (p.artefacts as ArtefactData[]).map(art => ({
                ...art,
                visible: art.visible ?? true
            })),
            isRule: markedAsRule,
            isFirstOrder: markedAsRule && DrawingStore.firstOrderFromLayers(p.layers),
            isReversible: markedAsRule && !!p.isReversible,
            parentName: typeof p.parentName === 'string' ? p.parentName : undefined,
            proved: p.proved === true,
            rocqProof: typeof p.rocqProof === 'string' ? p.rocqProof : undefined,
            proofTrace: normalizeProofTrace(p.proofTrace) ?? undefined
        };
    }

    /** First name derived from `requestedName` not used in the store or reserved elsewhere. */
    public suggestUniqueName(requestedName: string, reservedNames: Iterable<string> = []): string {
        const reserved = new Set(reservedNames);
        if (!this.drawings.has(requestedName) && !reserved.has(requestedName)) {
            return requestedName;
        }
        let i = 1;
        while (this.drawings.has(`${requestedName} (${i})`) || reserved.has(`${requestedName} (${i})`)) {
            i++;
        }
        return `${requestedName} (${i})`;
    }

    private uniqueName(requestedName: string): string {
        return this.suggestUniqueName(requestedName);
    }

    /**
     * Inspect an imported drawing without mutating the store. Reports whether
     * the name is new, an exact duplicate, a data-only collision or a
     * structural collision, and suggests a non-conflicting name.
     */
    public inspectDrawingImport(
        parsed: unknown,
        _sortStore: SortStore,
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
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const requestedName = built.name;
        const reserved = new Set(reservedNames);
        const inStore = this.drawings.has(requestedName);
        if (!inStore && !reserved.has(requestedName)) {
            return { requestedName, suggestedName: requestedName, collision: 'new', proofDiffers: false, traceDiffers: false, built };
        }

        const suggestedName = this.suggestUniqueName(requestedName, reserved);
        if (!inStore) {
            // Another drawing in the same archive already reserved the name.
            return { requestedName, suggestedName, collision: 'structural', proofDiffers: false, traceDiffers: false, built };
        }

        const existing = DrawingStore.validateAndBuildDrawing(
            JSON.parse(this.exportDrawingJSON(requestedName))
        );
        const proofDiffers = existing.rocqProof !== built.rocqProof;
        const traceDiffers = !proofTracesEqual(existing.proofTrace, built.proofTrace);
        // Rules that only differ in their recorded proof (script and/or trace)
        // are otherwise identical; the import dialog offers which side to keep.
        if (DrawingStore.canonicalDrawing(existing, false, true) === DrawingStore.canonicalDrawing(built, false, true)) {
            if (proofDiffers || traceDiffers) {
                return {
                    requestedName,
                    suggestedName,
                    collision: 'proofOnly',
                    proofDiffers,
                    traceDiffers,
                    built,
                    existing
                };
            }
            return { requestedName, suggestedName, collision: 'duplicate', proofDiffers, traceDiffers, built, existing };
        }
        if (DrawingStore.canonicalDrawing(existing, true, true) === DrawingStore.canonicalDrawing(built, true, true)) {
            return { requestedName, suggestedName, collision: 'dataOnly', proofDiffers, traceDiffers, built, existing };
        }
        return { requestedName, suggestedName, collision: 'structural', proofDiffers, traceDiffers, built, existing };
    }

    private storeImportedDrawing(parsed: unknown, sortStore: SortStore): { name: string; requestedName: string; renamed: boolean } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const requestedName = built.name;
        const actualName = this.uniqueName(requestedName);
        const renamed = actualName !== requestedName;
        const live = DrawingStore.hydrateDrawing(built, sortStore);
        live.consolidateEqualities();
        this.drawings.set(actualName, live);
        if (built.parentName) {
            this.meta.set(actualName, { parentName: built.parentName });
        }
        if (built.proved) {
            this.proved.set(actualName, true);
        }
        return { name: actualName, requestedName, renamed };
    }

    public importDrawingJSON(jsonString: string, sortStore: SortStore): { name: string; requestedName: string; renamed: boolean } {
        return this.storeImportedDrawing(DrawingStore.parseImportJSON(jsonString), sortStore);
    }

    public importDrawingsJSON(jsonString: string, sortStore: SortStore): { names: string[]; renames: Array<{ requested: string; actual: string }> } {
        const parsed = DrawingStore.parseImportJSON(jsonString);
        const parsedRecord = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;

        if (parsedRecord && Array.isArray(parsedRecord.drawings)) {
            const names: string[] = [];
            const renames: Array<{ requested: string; actual: string }> = [];
            for (const item of parsedRecord.drawings) {
                const result = this.storeImportedDrawing(item, sortStore);
                names.push(result.name);
                if (result.renamed) {
                    renames.push({ requested: result.requestedName, actual: result.name });
                }
            }
            return { names, renames };
        }

        const result = this.storeImportedDrawing(parsed, sortStore);
        return {
            names: [result.name],
            renames: result.renamed ? [{ requested: result.requestedName, actual: result.name }] : []
        };
    }

    private static stableStringify(value: unknown): string {
        if (Array.isArray(value)) {
            return `[${value.map(item => DrawingStore.stableStringify(item)).join(',')}]`;
        }
        if (value && typeof value === "object") {
            const entries = Object.entries(value as Record<string, unknown>)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, item]) => `${JSON.stringify(key)}:${DrawingStore.stableStringify(item)}`);
            return `{${entries.join(',')}}`;
        }
        return JSON.stringify(value) ?? 'null';
    }

    private static canonicalDrawing(saved: SavedDrawing, ignoreData: boolean, ignoreProofs = false): string {
        const base = ignoreProofs
            ? (({ rocqProof: _proof, proofTrace: _trace, ...rest }) => rest)(saved)
            : saved;
        const canonical: SavedDrawing = {
            ...base,
            layers: saved.layers,
            artefacts: saved.artefacts.map(art => ({
                ...art,
                data: ignoreData ? {} : art.data
            }))
        };
        return DrawingStore.stableStringify(canonical);
    }

    private storeHydratedDrawing(name: string, built: SavedDrawing, sortStore: SortStore): void {
        const live = DrawingStore.hydrateDrawing(built, sortStore);
        live.consolidateEqualities();
        this.drawings.set(name, live);
        if (built.parentName) {
            this.meta.set(name, { parentName: built.parentName });
        } else {
            this.meta.delete(name);
        }
        if (built.proved) {
            this.proved.set(name, true);
        } else {
            this.proved.delete(name);
        }
    }

    /**
     * Import one drawing using the merge policy requested for HRX archives.
     * Exact duplicates are skipped; drawings differing only in artefact data are
     * handed to `resolveConflict`; structurally different drawings are renamed.
     */
    public importSavedDrawingWithPolicy(
        parsed: unknown,
        sortStore: SortStore,
        resolveConflict: (name: string, existing: SavedDrawing, imported: SavedDrawing) => 'keepExisting' | 'keepImported'
    ): { name: string; requestedName: string; action: 'added' | 'renamed' | 'kept' | 'replaced' } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const requestedName = built.name;

        if (!this.drawings.has(requestedName)) {
            const actualName = this.uniqueName(requestedName);
            this.storeHydratedDrawing(actualName, built, sortStore);
            return {
                name: actualName,
                requestedName,
                action: actualName === requestedName ? 'added' : 'renamed'
            };
        }

        const existing = DrawingStore.validateAndBuildDrawing(
            JSON.parse(this.exportDrawingJSON(requestedName))
        );
        if (DrawingStore.canonicalDrawing(existing, false) === DrawingStore.canonicalDrawing(built, false)) {
            return { name: requestedName, requestedName, action: 'kept' };
        }
        if (DrawingStore.canonicalDrawing(existing, true) === DrawingStore.canonicalDrawing(built, true)) {
            const choice = resolveConflict(requestedName, existing, built);
            if (choice === 'keepExisting') {
                return { name: requestedName, requestedName, action: 'kept' };
            }
            this.storeHydratedDrawing(requestedName, built, sortStore);
            return { name: requestedName, requestedName, action: 'replaced' };
        }

        const actualName = this.uniqueName(requestedName);
        this.storeHydratedDrawing(actualName, built, sortStore);
        return { name: actualName, requestedName, action: 'renamed' };
    }

    /**
     * Import one drawing using the decision made in the HRX preview dialog.
     * Unlike `importSavedDrawingWithPolicy`, this never prompts and never
     * silently renames: the caller specifies exactly what to do.
     */
    public importSavedDrawingWithDecision(
        parsed: unknown,
        sortStore: SortStore,
        decision: { kind: 'add' | 'replace' | 'rename'; name?: string }
    ): { name: string; action: 'added' | 'replaced' | 'renamed' } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const name = decision.kind === 'replace' ? built.name : (decision.name ?? '').trim();
        if (!name) {
            throw new Error("Consistency Check Failed: Renamed drawing must have a non-empty name.");
        }
        this.storeHydratedDrawing(name, built, sortStore);
        return {
            name,
            action: decision.kind === 'rename' ? 'renamed' : decision.kind === 'replace' ? 'replaced' : 'added'
        };
    }

    /**
     * Apply a proof-only import choice: the drawing is structurally identical to
     * the workspace one, so only its recorded proof script and trace are taken
     * from the archive (or kept from the workspace when `useImported` is false).
     */
    public importSavedDrawingWithProofChoice(
        parsed: unknown,
        sortStore: SortStore,
        useImported: boolean
    ): { name: string; action: 'replaced' } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const name = built.name;
        const existing = DrawingStore.validateAndBuildDrawing(
            JSON.parse(this.exportDrawingJSON(name))
        );
        const merged: SavedDrawing = {
            ...built,
            rocqProof: useImported ? built.rocqProof : existing.rocqProof,
            proofTrace: useImported ? built.proofTrace : existing.proofTrace
        };
        this.storeHydratedDrawing(name, merged, sortStore);
        return { name, action: 'replaced' };
    }

    public getDrawing(name: string): DrawingStoreEntry | undefined {
        const drawing = this.drawings.get(name);
        if (!drawing) {
            return undefined;
        }
        return {
            name,
            drawing,
            parentName: this.meta.get(name)?.parentName,
            proved: !!this.proved.get(name)
        };
    }

    public getAllDrawings(): DrawingStoreEntry[] {
        return Array.from(this.drawings.keys()).map(name => ({
            name,
            drawing: this.drawings.get(name)!,
            parentName: this.meta.get(name)?.parentName,
            proved: !!this.proved.get(name)
        }));
    }

    public getAllNames(): string[] {
        return Array.from(this.drawings.keys());
    }

    /**
     * Materialize a rule instance. Stored rules are returned as-is; a virtual
     * copy is cloned from its source with every artefact sort remapped. The
     * clone is intentionally not added to the store.
     */
    public instantiateRule(ref: RuleInstanceRef, sortStore: SortStore): Drawing | undefined {
        const source = this.drawings.get(ref.sourceName);
        if (!source) return undefined;
        if (!ref.remap || Object.keys(ref.remap).length === 0) {
            return source;
        }
        const saved = DrawingStore.drawingToSavedDrawing(ref.name, source);
        saved.artefacts = saved.artefacts.map(artefact => ({
            ...artefact,
            sortName: remapSortName(artefact.sortName, ref.remap)
        }));
        // The source script and trace name the original sorts and rules, so
        // they are not inherited by the remapped instance.
        saved.rocqProof = undefined;
        saved.proofTrace = undefined;
        return DrawingStore.hydrateDrawing(saved, sortStore);
    }

    /**
     * Resolve a rule name used by a proof trace. Stored drawings win; otherwise
     * the name is looked up among the virtual instances of every structure.
     */
    public resolveRuleInstanceByName(name: string, sortStore: SortStore): Drawing | undefined {
        const stored = this.drawings.get(name);
        if (stored) return stored;
        for (const structure of this.structures.values()) {
            const instance = this.getStructureRuleInstances(structure.name, sortStore).get(name);
            if (instance) {
                return this.instantiateRule(instance, sortStore);
            }
        }
        return undefined;
    }

    private static normalizeStructureRules(rules: StructureRuleRef[]): StructureRuleRef[] {
        if (!Array.isArray(rules)) {
            throw new Error("Consistency Check Failed: Structure rules must be an array.");
        }
        const seen = new Set<string>();
        const normalized: StructureRuleRef[] = [];
        for (const rule of rules) {
            const normalizedRule = normalizeStructureRuleRef(rule);
            const key = structureRuleRefKey(normalizedRule);
            if (!seen.has(key)) {
                seen.add(key);
                normalized.push(normalizedRule);
            }
        }
        return normalized;
    }

    private static copyStructureRules(rules: StructureRuleRef[]): StructureRuleRef[] {
        return rules.map(rule => typeof rule === "string"
            ? rule
            : { copyOf: rule.copyOf, remap: { ...rule.remap } });
    }

    public getStructures(): StructureDefinition[] {
        return Array.from(this.structures.values()).map(structure => ({
            name: structure.name,
            rules: DrawingStore.copyStructureRules(structure.rules)
        }));
    }

    public getStructure(name: string): StructureDefinition | undefined {
        const structure = this.structures.get(name);
        return structure
            ? { name: structure.name, rules: DrawingStore.copyStructureRules(structure.rules) }
            : undefined;
    }

    /**
     * Add or replace a structure. Returns whether the definition was added,
     * replaced, or was already present unchanged.
     */
    public setStructure(name: string, rules: StructureRuleRef[]): "added" | "replaced" | "kept" {
        const trimmedName = name.trim();
        if (!trimmedName) {
            throw new Error("Consistency Check Failed: Structure name cannot be empty.");
        }
        const normalizedRules = DrawingStore.normalizeStructureRules(rules);
        for (const ruleRef of normalizedRules) {
            if (typeof ruleRef === "string") continue;
            const source = this.drawings.get(ruleRef.copyOf);
            if (!source) {
                throw new Error(`Consistency Check Failed: Rule copy source '${ruleRef.copyOf}' does not exist.`);
            }
            if (!source.isRule) {
                throw new Error(`Consistency Check Failed: Rule copy source '${ruleRef.copyOf}' is not a rule.`);
            }
            const usedSorts = new Set(source.getArtefacts().map(artefact => artefact.sortName));
            for (const [from, to] of Object.entries(ruleRef.remap)) {
                if (from === "Equality" || to === "Equality") {
                    throw new Error("Consistency Check Failed: The built-in Equality sort cannot be remapped.");
                }
                if (!usedSorts.has(from)) {
                    throw new Error(`Consistency Check Failed: Rule '${ruleRef.copyOf}' does not use sort '${from}'.`);
                }
            }
        }
        const existing = this.structures.get(trimmedName);
        if (!existing) {
            this.structures.set(trimmedName, { name: trimmedName, rules: normalizedRules });
            return "added";
        }
        const unchanged = existing.rules.length === normalizedRules.length &&
            existing.rules.every((rule, index) =>
                structureRuleRefKey(rule) === structureRuleRefKey(normalizedRules[index]));
        if (!unchanged) {
            this.structures.set(trimmedName, { name: trimmedName, rules: normalizedRules });
        }
        return unchanged ? "kept" : "replaced";
    }

    /**
     * Closes a structure over its listed axioms, proof traces, and reversible
     * second-order rules. A reversible rule is available as soon as every sort
     * outside its conclusion layer is available; making it available also makes
     * its conclusion sorts available, so definitions can introduce new sorts.
     * Proof-derived rules do not contribute sorts, matching the historical
     * "listed axioms only" behaviour of `getStructureSortNames`.
     *
     * An explicitly declared rule copy seeds a remap family: every stored rule
     * that mentions a remapped sort also has a virtual instance under the same
     * remap, available by the usual proof-trace and reversibility closure.
     */
    private computeStructureAvailability(name: string, sortStore?: SortStore): {
        ruleNames: Set<string>;
        sortNames: Set<string>;
        instances: Map<string, RuleInstanceRef>;
    } {
        const ruleNames = new Set<string>();
        const sortNames = new Set<string>(["Equality"]);
        const instances = new Map<string, RuleInstanceRef>();
        const structure = this.structures.get(name);
        if (!structure) {
            return { ruleNames, sortNames, instances };
        }

        const rules = this.getAllDrawings().filter(entry => entry.drawing.isRule);
        const rulesByName = new Map(rules.map(entry => [entry.name, entry]));
        const remappedSorts = (drawing: Drawing, remap: Record<string, string>): string[] =>
            drawing.getArtefacts().map(artefact => remapSortName(artefact.sortName, remap));
        const mentionsAny = (drawing: Drawing, sorts: Set<string>): boolean =>
            drawing.getArtefacts().some(artefact => sorts.has(artefact.sortName));

        const addInstance = (ref: RuleInstanceRef, contributeSorts: boolean): boolean => {
            const inserted = !instances.has(ref.name);
            if (inserted) {
                instances.set(ref.name, ref);
                ruleNames.add(ref.name);
            }
            if (contributeSorts) {
                const entry = rulesByName.get(ref.sourceName);
                if (entry) {
                    for (const sortName of remappedSorts(entry.drawing, ref.remap ?? {})) {
                        sortNames.add(sortName);
                    }
                }
            }
            return inserted;
        };

        // Explicitly listed stored rules.
        for (const ruleRef of structure.rules) {
            if (typeof ruleRef !== "string") continue;
            const entry = rulesByName.get(ruleRef);
            if (!entry) continue;
            addInstance({
                name: ruleRef,
                displayName: ruleRef,
                sourceName: ruleRef
            }, true);
        }

        // Remap families seeded by explicit copies. Each family knows every
        // stored rule it can instantiate, but nothing is cloned until used.
        const families = structure.rules
            .filter((ruleRef): ruleRef is StructureRuleCopy => typeof ruleRef !== "string")
            .map(ruleRef => {
                const remap = normalizeSortRemap(ruleRef.remap);
                const domain = new Set(Object.keys(remap));
                const familyRefs = new Map<string, RuleInstanceRef>();
                for (const entry of rules) {
                    if (!mentionsAny(entry.drawing, domain)) continue;
                    familyRefs.set(entry.name, {
                        name: ruleCopyName(entry.name, remap),
                        displayName: entry.name,
                        sourceName: entry.name,
                        remap
                    });
                }
                return { sourceName: ruleRef.copyOf, remap, familyRefs };
            });

        for (const family of families) {
            const entry = rulesByName.get(family.sourceName);
            if (!entry) continue;
            addInstance({
                name: ruleCopyName(family.sourceName, family.remap),
                displayName: family.sourceName,
                sourceName: family.sourceName,
                remap: family.remap
            }, true);
        }

        const expandSortDependencies = (): boolean => {
            if (!sortStore) return false;
            let added = false;
            const pending = [...sortNames];
            while (pending.length > 0) {
                const sortName = pending.pop()!;
                const definition = sortStore.getSort(sortName);
                if (!definition) continue;
                for (const dependency of Object.values(definition.dependencies)) {
                    if (!sortNames.has(dependency)) {
                        sortNames.add(dependency);
                        pending.push(dependency);
                        added = true;
                    }
                }
            }
            return added;
        };

        type RemapFamily = (typeof families)[number];
        const transportUsed = (used: string, family: RemapFamily): string =>
            family.familyRefs.get(used)?.name ?? used;

        let changed = true;
        while (changed) {
            changed = expandSortDependencies();
            for (const entry of rules) {
                if (ruleNames.has(entry.name)) continue;

                // Check the reversible condition first: a rule that qualifies
                // must contribute its conclusion sorts even when it also has
                // an already-satisfied proof trace.
                if (entry.drawing.isReversible) {
                    const requiredSorts = reversibleNonConclusionSortNames(entry.drawing);
                    if (requiredSorts &&
                        [...requiredSorts].every(sortName => sortNames.has(sortName))) {
                        addInstance({
                            name: entry.name,
                            displayName: entry.name,
                            sourceName: entry.name
                        }, true);
                        changed = true;
                        continue;
                    }
                }

                const trace = entry.drawing.proofTrace;
                if (trace && trace.usedRuleNames.every(used => ruleNames.has(used))) {
                    if (addInstance({
                        name: entry.name,
                        displayName: entry.name,
                        sourceName: entry.name
                    }, false)) {
                        changed = true;
                    }
                }
            }

            for (const family of families) {
                for (const [sourceName, ref] of family.familyRefs) {
                    if (ruleNames.has(ref.name)) continue;
                    const entry = rulesByName.get(sourceName)!;
                    if (entry.drawing.isReversible) {
                        const requiredSorts = reversibleNonConclusionSortNames(entry.drawing);
                        if (requiredSorts &&
                            [...requiredSorts]
                                .map(sortName => remapSortName(sortName, family.remap))
                                .every(sortName => sortNames.has(sortName))) {
                            addInstance(ref, true);
                            changed = true;
                            continue;
                        }
                    }
                    const trace = entry.drawing.proofTrace;
                    if (trace &&
                        trace.usedRuleNames.every(used =>
                            ruleNames.has(transportUsed(used, family)))) {
                        if (addInstance(ref, false)) {
                            changed = true;
                        }
                    }
                }
            }
        }
        expandSortDependencies();
        return { ruleNames, sortNames, instances };
    }

    /**
     * Rules available in a structure: the listed axioms, every rule whose
     * recorded proof only uses available rules, and every reversible
     * second-order rule whose non-conclusion sorts are all available.
     */
    public getStructureRuleNames(name: string, sortStore?: SortStore): Set<string> {
        return this.computeStructureAvailability(name, sortStore).ruleNames;
    }

    /** Available rule instances, including virtual remapped copies. */
    public getStructureRuleInstances(name: string, sortStore?: SortStore): Map<string, RuleInstanceRef> {
        return this.computeStructureAvailability(name, sortStore).instances;
    }

    /**
     * Sorts shown in the artefact panel for a structure: those introduced by
     * the listed axioms and by automatically available reversible rules, plus
     * their transitive dependencies. Proof-derived rules do not add sorts.
     * Equality is always available.
     */
    public getStructureSortNames(name: string, sortStore: SortStore): Set<string> {
        return this.computeStructureAvailability(name, sortStore).sortNames;
    }

    // Drawings are displayed as a forest: roots first, then each drawing's
    // children. Ordering therefore only makes sense among siblings, so a
    // missing parent is treated as a root (matching the drawings panel).
    private effectiveParentName(name: string): string | undefined {
        const parentName = this.meta.get(name)?.parentName;
        return parentName && this.drawings.has(parentName) ? parentName : undefined;
    }

    private siblingNames(name: string): string[] {
        if (!this.drawings.has(name)) {
            return [];
        }
        const parentName = this.effectiveParentName(name);
        return Array.from(this.drawings.keys())
            .filter(other => this.effectiveParentName(other) === parentName);
    }

    public canMoveDrawing(name: string, delta: -1 | 1): boolean {
        if (!this.drawings.has(name)) {
            return false;
        }
        const siblings = this.siblingNames(name);
        const idx = siblings.indexOf(name);
        return idx !== -1 && idx + delta >= 0 && idx + delta < siblings.length;
    }

    public moveDrawing(name: string, delta: -1 | 1): void {
        if (!this.drawings.has(name)) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        const siblings = this.siblingNames(name);
        const idx = siblings.indexOf(name);
        const neighbourIdx = idx + delta;
        if (idx === -1 || neighbourIdx < 0 || neighbourIdx >= siblings.length) {
            return;
        }
        const names = Array.from(this.drawings.keys());
        const a = names.indexOf(name);
        const b = names.indexOf(siblings[neighbourIdx]);
        [names[a], names[b]] = [names[b], names[a]];
        // SvelteMap has no move operation: rebuild it in place so reactivity is
        // preserved (reassigning the field would not notify its readers).
        const entries = names.map(n => [n, this.drawings.get(n)!] as const);
        this.drawings.clear();
        for (const [n, drawing] of entries) {
            this.drawings.set(n, drawing);
        }
    }

    public renameDrawing(oldName: string, newName: string): Drawing {
        const drawing = this.drawings.get(oldName);
        if (!drawing) {
            throw new Error(`Consistency Check Failed: Drawing '${oldName}' does not exist.`);
        }
        const trimmed = newName.trim();
        if (!trimmed) {
            throw new Error("Consistency Check Failed: Drawing name cannot be empty.");
        }
        if (trimmed === oldName) {
            return drawing;
        }
        if (this.drawings.has(trimmed)) {
            throw new Error(`Consistency Check Failed: A drawing named '${trimmed}' already exists.`);
        }
        this.drawings.delete(oldName);
        this.drawings.set(trimmed, drawing);
        const m = this.meta.get(oldName);
        if (m) {
            this.meta.delete(oldName);
            this.meta.set(trimmed, m);
        }
        if (this.proved.has(oldName)) {
            const p = this.proved.get(oldName)!;
            this.proved.delete(oldName);
            this.proved.set(trimmed, p);
        }
        for (const [childName, child] of Array.from(this.meta.entries())) {
            if (child.parentName === oldName) {
                this.meta.set(childName, { parentName: trimmed });
            }
        }
        return drawing;
    }

    public deleteDrawing(name: string): boolean {
        const children: string[] = [];
        for (const [childName, child] of this.meta) {
            if (child.parentName === name) {
                children.push(childName);
            }
        }
        for (const childName of children) {
            this.deleteDrawing(childName);
        }
        const removed = this.drawings.delete(name);
        this.meta.delete(name);
        this.proved.delete(name);
        return removed;
    }

    public setDrawingParent(name: string, parentName: string): void {
        if (!this.drawings.has(name)) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        this.meta.set(name, { parentName });
    }

    public clear(): void {
        this.drawings.clear();
        this.meta.clear();
        this.proved.clear();
        this.structures.clear();
    }

    /** Serialize every drawing-store entry, including its tree metadata. */
    public snapshotDrawings(): DrawingStoreSnapshotEntry[] {
        return this.getAllDrawings().map(entry => ({
            name: entry.name,
            saved: DrawingStore.drawingToSavedDrawing(entry.name, entry.drawing),
            parentName: entry.parentName,
            proved: entry.proved
        }));
    }

    /**
     * Rewind the store to a snapshot taken by `snapshotDrawings`. Existing
     * drawings are updated in place so live references stay valid, drawings
     * created after the snapshot are removed, and the original order is
     * restored.
     */
    public restoreDrawingsSnapshot(entries: DrawingStoreSnapshotEntry[], sortStore: SortStore): void {
        const keep = new Set(entries.map(entry => entry.name));
        for (const name of this.getAllNames()) {
            if (!keep.has(name)) {
                this.deleteDrawing(name);
            }
        }

        const ordered = new Map<string, Drawing>();
        for (const entry of entries) {
            const rebuilt = DrawingStore.hydrateDrawing(entry.saved, sortStore);
            const live = this.drawings.get(entry.name);
            if (live) {
                live.adoptStateFrom(rebuilt);
                ordered.set(entry.name, live);
            } else {
                ordered.set(entry.name, rebuilt);
            }
            this.meta.delete(entry.name);
            if (entry.parentName) {
                this.meta.set(entry.name, { parentName: entry.parentName });
            }
            if (entry.proved) {
                this.proved.set(entry.name, true);
            } else {
                this.proved.delete(entry.name);
            }
        }

        // Rebuild the map so the drawings panel sees the snapshot order again.
        this.drawings.clear();
        for (const [name, live] of ordered) {
            this.drawings.set(name, live);
        }
    }
}
