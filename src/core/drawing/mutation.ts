import type { Drawing } from '../drawing.svelte.ts';
import {
    Artefact,
    EqualityArtefact,
    artefactChildren
} from '../artefact.svelte.ts';
import { isChainPath } from '../chainPaths';
import { getAttributeType, withSliderDefaults } from '../sorts';
import { newEqualityArtefact, areEqual } from './equality';
import { validateSortEquations } from './validation';
import { getTransitiveDependants } from './dependencies';

export function newArtefact(
    drawing: Drawing,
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
        return newEqualityArtefact(drawing, children, layerId, data);
    }

    const sortDef = drawing.sortStore.getSort(sortName);
    if (!sortDef) {
        throw new Error(`Consistency Check Failed: Sort '${sortName}' is not defined.`);
    }

    // A slider left out of `data` falls back to its declared default.
    const resolvedData = withSliderDefaults(sortDef, data);
    if (sortDef.chain && (resolvedData.label === undefined || resolvedData.label === '')) {
        resolvedData.label = '...';
    }

    const layers = drawing.getLayersMap();
    const targetLayerId = layerId || (layers.size > 0 ? Array.from(layers.keys())[0] : "root");
    if (!layers.has(targetLayerId)) {
        throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
    }

    const allowedAncestors = drawing.getAncestors(targetLayerId);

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
        if (isChainPath(providedValue)) {
            for (const el of providedValue.elements) {
                if (!allowedAncestors.has(el.layerId)) {
                    const elLayerName = drawing.getLayer(el.layerId)?.name || el.layerId;
                    const targetLayerName = drawing.getLayer(targetLayerId)?.name || targetLayerId;
                    throw new Error(`Consistency Check Failed: Dependency '${depKey}' element '${el.data.label || el.sortName}' (in layer '${elLayerName}') is not in layer '${targetLayerName}' or any of its lower ancestor layers.`);
                }
            }
        } else if (!allowedAncestors.has(providedValue.layerId)) {
            const depLayerName = drawing.getLayer(providedValue.layerId)?.name || providedValue.layerId;
            const targetLayerName = drawing.getLayer(targetLayerId)?.name || targetLayerId;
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

    const artefact = new Artefact(drawing.mintId(), sortDef.name, { ...dependencies }, resolvedData, sortDef.drawFunction, targetLayerId);
    if (validateEquations) {
        validateSortEquations(drawing, artefact);
    }
    drawing.getArtefacts().push(artefact);

    return artefact;
}

// Restore a persisted artefact carrying its own stable id (e.g. legacy
// `art_N` or freshly-minted `aN`), advancing the minting counter past
// adopted ids and rejecting duplicates.
export function adoptArtefact(
    drawing: Drawing,
    id: string,
    sortName: string,
    dependencies: Record<string, Artefact>,
    data: Record<string, any>,
    layerId: string,
    visible: boolean = true
): Artefact {
    if (getArtefactById(drawing, id)) {
        throw new Error(`Consistency Check Failed: Duplicate artefact id '${id}' while loading drawing.`);
    }
    drawing.advanceArtefactIdFromAdopted(id);
    let art: Artefact;
    if (sortName === "Equality") {
        art = new EqualityArtefact(id, Object.values(dependencies), data, layerId, visible);
    } else {
        const sortDef = drawing.sortStore.getSort(sortName);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${sortName}' is not defined.`);
        }
        // A slider absent from a persisted artefact (e.g. saved before the
        // sort declared it) falls back to its default rather than loading undefined.
        const resolvedData = withSliderDefaults(sortDef, data);
        if (sortDef.chain && (resolvedData.label === undefined || resolvedData.label === '')) {
            resolvedData.label = '...';
        }
        art = new Artefact(id, sortDef.name, { ...dependencies }, resolvedData, sortDef.drawFunction, layerId, visible);
    }
    drawing.getArtefacts().push(art);
    return art;
}

export function getArtefactById(drawing: Drawing, id: string): Artefact | undefined {
    return drawing.getArtefacts().find(art => art.id === id);
}

export function moveArtefact(drawing: Drawing, artefact: Artefact, delta: -1 | 1): void {
    const artefacts = drawing.getArtefacts();
    const idx = artefacts.indexOf(artefact);
    if (idx === -1) {
        throw new Error("Consistency Check Failed: Artefact does not belong to drawing.");
    }
    let neighbourIdx = idx + delta;
    while (neighbourIdx >= 0 && neighbourIdx < artefacts.length) {
        const neighbour = artefacts[neighbourIdx];
        if (neighbour.sortName === artefact.sortName && neighbour.layerId === artefact.layerId) {
            if (Math.abs(neighbourIdx - idx) === 1) {
                artefacts[idx] = neighbour;
                artefacts[neighbourIdx] = artefact;
            } else {
                artefacts.splice(idx, 1);
                if (delta === -1) {
                    artefacts.splice(neighbourIdx + 1, 0, artefact);
                } else {
                    artefacts.splice(neighbourIdx - 1, 0, artefact);
                }
            }
            return;
        }
        neighbourIdx += delta;
    }
}

export function removeArtefact(drawing: Drawing, target: Artefact): void {
    drawing.validatedMutation(() => {
        drawing.replaceArtefacts(drawing.getArtefacts().filter(art => !art.getSelfAndDependencies().has(target)));
        // Remove any equality artefacts whose children count fell below 2
        drawing.replaceArtefacts(drawing.getArtefacts().filter(art => {
            if (art.sortName === "Equality") {
                const children = artefactChildren(art);
                return children.length >= 2;
            }
            return true;
        }));
    });
}

export function duplicateArtefact(
    drawing: Drawing,
    original: Artefact,
    dependencies: Record<string, Artefact>,
    data: Record<string, any>,
    layerId?: string
): { artefact: Artefact; equality: EqualityArtefact } {
    const result = duplicateArtefacts(drawing, original, dependencies, data, layerId, []);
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
export function duplicateArtefacts(
    drawing: Drawing,
    original: Artefact,
    dependencies: Record<string, Artefact>,
    data: Record<string, any>,
    layerId?: string,
    alsoDuplicate: Artefact[] = []
): { created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> } {
    return drawing.validatedMutation(() => duplicateArtefactsImpl(drawing, original, dependencies, data, layerId, alsoDuplicate));
}

function duplicateArtefactsImpl(
    drawing: Drawing,
    original: Artefact,
    dependencies: Record<string, Artefact>,
    data: Record<string, any>,
    layerId?: string,
    alsoDuplicate: Artefact[] = []
): { created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> } {
    if (!drawing.getArtefacts().includes(original)) {
        throw new Error("Consistency Check Failed: Cannot duplicate an artefact that does not exist in the drawing.");
    }
    if (original.sortName === "Equality" || original instanceof EqualityArtefact) {
        throw new Error("Consistency Check Failed: Cannot duplicate an equality artefact.");
    }

    const targetLayerId = layerId || original.layerId;
    if (!drawing.getLayersMap().has(targetLayerId)) {
        throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
    }

    const sortDef = drawing.sortStore.getSort(original.sortName);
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
        if (!areEqual(drawing, origDep, newDep, targetLayerId)) {
            throw new Error(`Consistency Check Failed: Dependency '${depKey}' for duplicate of '${original.data.label || original.sortName}' must be provably equal to the original's dependency '${origDep.data.label || origDep.sortName}'.`);
        }
    }

    // Validate/normalize the also-duplicate set.
    const uniqueAlso: Artefact[] = [];
    const seen = new Set<Artefact>();
    for (const art of alsoDuplicate) {
        if (art === original) continue;
        if (seen.has(art)) continue;
        if (!drawing.getArtefacts().includes(art)) {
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
    const allowed = new Set<Artefact>(getTransitiveDependants(drawing, [original]));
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

    const primary = newArtefact(drawing, original.sortName, dependencies, JSON.parse(JSON.stringify(data)), targetLayerId);
    primary.visible = original.visible;
    const primaryEquality = newEqualityArtefact(drawing, [original, primary], targetLayerId);
    copies.set(original, primary);
    created.push({ original, artefact: primary, equality: primaryEquality });

    for (const art of ordered) {
        const remappedDeps: Record<string, Artefact> = {};
        for (const [depKey, dep] of Object.entries(art.dependencies)) {
            remappedDeps[depKey] = copies.get(dep) ?? dep;
        }
        const copy = newArtefact(drawing, art.sortName, remappedDeps, JSON.parse(JSON.stringify(art.data)), art.layerId);
        copy.visible = art.visible;
        const equality = newEqualityArtefact(drawing, [art, copy], art.layerId);
        copies.set(art, copy);
        created.push({ original: art, artefact: copy, equality });
    }

    return { created };
}

export function forgetSvgRefs(drawing: Drawing): void {
    for (const art of drawing.getArtefacts()) {
        art.svgElement = null;
    }
}
