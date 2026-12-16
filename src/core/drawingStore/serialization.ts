import { normalizeProofTrace, proofTracesEqual } from '../../proof_trace';
import { SortStore } from '../sorts';
import { processWhenReady } from '../artefact.svelte.ts';
import type { Artefact } from '../artefact.svelte.ts';
import { isChainPath, createChainPath } from '../chainPaths';
import { Drawing, checkRuleStructure } from '../drawing.svelte.ts';
import type { DrawingStoreState } from './state';
import { firstOrderFromLayers, requireStructureName } from './state';
import { suggestUniqueName, uniqueName } from './naming';
import type {
    ArtefactData,
    LayerData,
    SavedDrawing
} from './types';

export function drawingToSavedDrawing(name: string, drawing: Drawing): SavedDrawing {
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
        const serializedDeps: Record<string, string | string[]> = {};
        for (const [key, val] of Object.entries(art.dependencies)) {
            if (val) {
                if (isChainPath(val)) {
                    serializedDeps[key] = val.elements.map(el => el.id);
                } else {
                    serializedDeps[key] = val.id;
                }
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
        isFirstOrder: markedAsRule && firstOrderFromLayers(layersData),
        isReversible: drawing.isReversible,
        ...(drawing.isAxiom ? { isAxiom: true } : {}),
        rocqProof: drawing.rocqProof ?? undefined,
        proofTrace: drawing.proofTrace ?? undefined
    };
}

export function hydrateDrawing(savedDrawing: SavedDrawing, sortStore: SortStore): Drawing {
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
        const sortDef = sortStore.getSort(artData.sortName);
        for (const [depKey, depVal] of Object.entries(artData.dependencies)) {
            if (Array.isArray(depVal)) {
                const elements: Artefact[] = [];
                for (const id of depVal) {
                    if (!createdArtefacts.has(id)) {
                        return null;
                    }
                    elements.push(createdArtefacts.get(id)!);
                }
                const depSortName = sortDef?.dependencies[depKey];
                const depSortDef = depSortName ? sortStore.getSort(depSortName) : undefined;
                if (!depSortDef?.chain) {
                    throw new Error(`Consistency Check Failed: Array dependency '${depKey}' provided for non-chain sort '${depSortName}'.`);
                }
                resolvedDeps[depKey] = createChainPath(elements, depSortDef.chain);
            } else {
                if (!createdArtefacts.has(depVal)) {
                    return null;
                }
                const depArt = createdArtefacts.get(depVal)!;
                const depSortName = sortDef?.dependencies[depKey];
                const depSortDef = depSortName ? sortStore.getSort(depSortName) : undefined;
                if (depSortDef?.chain) {
                    resolvedDeps[depKey] = createChainPath([depArt], depSortDef.chain);
                } else {
                    resolvedDeps[depKey] = depArt;
                }
            }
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
    if (savedDrawing.isAxiom) {
        drawing.setIsAxiom(true);
    }
    drawing.setRocqProof(savedDrawing.rocqProof ?? null);
    drawing.setProofTrace(savedDrawing.proofTrace ?? null);
    return drawing;
}

export function cloneDrawing(source: Drawing, sortStore: SortStore): Drawing {
    return hydrateDrawing(drawingToSavedDrawing("Clone", source), sortStore);
}

export function savedDrawingForStoreEntry(state: DrawingStoreState, name: string): SavedDrawing {
    const drawing = state.drawings.get(name);
    if (!drawing) {
        throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
    }
    const saved = drawingToSavedDrawing(name, drawing);
    saved.structureName = requireStructureName(state.drawingStructures.get(name), name);
    const parentName = state.meta.get(name)?.parentName;
    if (parentName) {
        saved.parentName = parentName;
    }
    return saved;
}

export function exportDrawingJSON(state: DrawingStoreState, name: string): string {
    return JSON.stringify(savedDrawingForStoreEntry(state, name), null, 2);
}

export function exportDrawingsJSON(state: DrawingStoreState, names?: string[]): string {
    const selected = names ?? Array.from(state.drawings.keys());
    const drawings = selected.map(name => savedDrawingForStoreEntry(state, name));
    return JSON.stringify({ drawings }, null, 2);
}

export function validateAndBuildDrawing(parsed: unknown): SavedDrawing {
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
        for (const [depKey, depVal] of Object.entries((art as Record<string, unknown>).dependencies as Record<string, unknown>)) {
            if (typeof depVal !== "string" && (!Array.isArray(depVal) || depVal.some(id => typeof id !== "string"))) {
                throw new Error(`Consistency Check Failed: Dependency '${depKey}' in artefact '${(art as Record<string, unknown>).id}' must be a string or array of strings.`);
            }
        }
    }

    const markedAsRule = !!p.isRule;

    if (markedAsRule) {
        const check = checkRuleStructure(p.layers);
        if (!check.isRule) {
            throw new Error(`Consistency Check Failed: Imported drawing '${trimmedName}' is marked as a rule but does not satisfy rule conditions: ${check.reason}`);
        }
    }

    const structureName = requireStructureName(
        typeof p.structureName === 'string' ? p.structureName : undefined,
        trimmedName
    );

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
        isFirstOrder: markedAsRule && firstOrderFromLayers(p.layers),
        isReversible: markedAsRule && !!p.isReversible,
        isAxiom: markedAsRule && !p.isReversible && !!p.isAxiom,
        structureName,
        parentName: typeof p.parentName === 'string' ? p.parentName : undefined,
        rocqProof: typeof p.rocqProof === 'string' ? p.rocqProof : undefined,
        proofTrace: normalizeProofTrace(p.proofTrace) ?? undefined
    };
}

/**
 * Inspect an imported drawing without mutating the store. Reports whether
 * the name is new, an exact duplicate, a data-only collision or a
 * structural collision, and suggests a non-conflicting name.
 */
export function inspectDrawingImport(
    state: DrawingStoreState,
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
    const built = validateAndBuildDrawing(parsed);
    const requestedName = built.name;
    const reserved = new Set(reservedNames);
    const inStore = state.drawings.has(requestedName);
    if (!inStore && !reserved.has(requestedName)) {
        return { requestedName, suggestedName: requestedName, collision: 'new', proofDiffers: false, traceDiffers: false, built };
    }

    const suggestedName = suggestUniqueName(state, requestedName, reserved);
    if (!inStore) {
        // Another drawing in the same archive already reserved the name.
        return { requestedName, suggestedName, collision: 'structural', proofDiffers: false, traceDiffers: false, built };
    }

    const existing = validateAndBuildDrawing(savedDrawingForStoreEntry(state, requestedName));
    const proofDiffers = existing.rocqProof !== built.rocqProof;
    const traceDiffers = !proofTracesEqual(existing.proofTrace, built.proofTrace);
    // Rules that only differ in their recorded proof (script and/or trace)
    // are otherwise identical; the import dialog offers which side to keep.
    if (canonicalDrawing(existing, false, true) === canonicalDrawing(built, false, true)) {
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
    if (canonicalDrawing(existing, true, true) === canonicalDrawing(built, true, true)) {
        return { requestedName, suggestedName, collision: 'dataOnly', proofDiffers, traceDiffers, built, existing };
    }
    return { requestedName, suggestedName, collision: 'structural', proofDiffers, traceDiffers, built, existing };
}

export function stableStringify(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(item => stableStringify(item)).join(',')}]`;
    }
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
        return `{${entries.join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

export function canonicalDrawing(saved: SavedDrawing, ignoreData: boolean, ignoreProofs = false): string {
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
    return stableStringify(canonical);
}

export function storeHydratedDrawing(
    state: DrawingStoreState,
    name: string,
    built: SavedDrawing,
    sortStore: SortStore
): void {
    const live = hydrateDrawing(built, sortStore);
    live.consolidateEqualities();
    state.drawings.set(name, live);
    state.drawingStructures.set(name, requireStructureName(built.structureName, name));
    if (built.parentName) {
        state.meta.set(name, { parentName: built.parentName });
    } else {
        state.meta.delete(name);
    }
}

/**
 * Import one drawing using the merge policy requested for HRX archives.
 * Exact duplicates are skipped; drawings differing only in artefact data are
 * handed to `resolveConflict`; structurally different drawings are renamed.
 */
export function importSavedDrawingWithPolicy(
    state: DrawingStoreState,
    parsed: unknown,
    sortStore: SortStore,
    resolveConflict: (name: string, existing: SavedDrawing, imported: SavedDrawing) => 'keepExisting' | 'keepImported'
): { name: string; requestedName: string; action: 'added' | 'renamed' | 'kept' | 'replaced' } {
    const built = validateAndBuildDrawing(parsed);
    const requestedName = built.name;

    if (!state.drawings.has(requestedName)) {
        const actualName = uniqueName(state, requestedName);
        storeHydratedDrawing(state, actualName, built, sortStore);
        return {
            name: actualName,
            requestedName,
            action: actualName === requestedName ? 'added' : 'renamed'
        };
    }

    const existing = validateAndBuildDrawing(savedDrawingForStoreEntry(state, requestedName));
    if (canonicalDrawing(existing, false) === canonicalDrawing(built, false)) {
        return { name: requestedName, requestedName, action: 'kept' };
    }
    if (canonicalDrawing(existing, true) === canonicalDrawing(built, true)) {
        const choice = resolveConflict(requestedName, existing, built);
        if (choice === 'keepExisting') {
            return { name: requestedName, requestedName, action: 'kept' };
        }
        storeHydratedDrawing(state, requestedName, built, sortStore);
        return { name: requestedName, requestedName, action: 'replaced' };
    }

    const actualName = uniqueName(state, requestedName);
    storeHydratedDrawing(state, actualName, built, sortStore);
    return { name: actualName, requestedName, action: 'renamed' };
}

/**
 * Import one drawing using the decision made in the HRX preview dialog.
 * Unlike `importSavedDrawingWithPolicy`, this never prompts and never
 * silently renames: the caller specifies exactly what to do.
 */
export function importSavedDrawingWithDecision(
    state: DrawingStoreState,
    parsed: unknown,
    sortStore: SortStore,
    decision: { kind: 'add' | 'replace' | 'rename'; name?: string }
): { name: string; action: 'added' | 'replaced' | 'renamed' } {
    const built = validateAndBuildDrawing(parsed);
    const name = decision.kind === 'replace' ? built.name : (decision.name ?? '').trim();
    if (!name) {
        throw new Error("Consistency Check Failed: Renamed drawing must have a non-empty name.");
    }
    storeHydratedDrawing(state, name, built, sortStore);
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
export function importSavedDrawingWithProofChoice(
    state: DrawingStoreState,
    parsed: unknown,
    sortStore: SortStore,
    useImported: boolean
): { name: string; action: 'replaced' } {
    const built = validateAndBuildDrawing(parsed);
    const name = built.name;
    const existing = validateAndBuildDrawing(savedDrawingForStoreEntry(state, name));
    const merged: SavedDrawing = {
        ...built,
        rocqProof: useImported ? built.rocqProof : existing.rocqProof,
        proofTrace: useImported ? built.proofTrace : existing.proofTrace
    };
    storeHydratedDrawing(state, name, merged, sortStore);
    return { name, action: 'replaced' };
}
