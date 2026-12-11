import type { Drawing } from '../drawing.svelte.ts';
import type { Artefact, ReverseDependencyInfo } from '../artefact.svelte.ts';

/**
 * Direct dependants: artefacts that reference `art` in any dependency slot.
 * Returns the dependant and the dep keys through which it references `art`.
 * Equality artefacts are included in the scan (they may reference artefacts),
 * but callers can filter them out; they cannot be duplicated.
 */
export function getDirectDependants(
    drawing: Drawing,
    art: Artefact
): { artefact: Artefact; depKeys: string[] }[] {
    const result: { artefact: Artefact; depKeys: string[] }[] = [];
    for (const other of drawing.getArtefacts()) {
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
export function getTransitiveDependants(drawing: Drawing, roots: Artefact[]): Artefact[] {
    const rootSet = new Set(roots);
    const seen = new Set<Artefact>();
    const queue = [...roots];
    while (queue.length > 0) {
        const current = queue.shift()!;
        for (const { artefact } of getDirectDependants(drawing, current)) {
            if (rootSet.has(artefact) || seen.has(artefact)) continue;
            seen.add(artefact);
            queue.push(artefact);
        }
    }
    return drawing.getArtefacts().filter(a => seen.has(a));
}

/**
 * Computes, once per draw, the reverse-dependency lookup used to inject a
 * boolean field per parent sort (a sort with exactly one dependency of the
 * artefact's sort) into the resolved data of every artefact.
 */
export function buildReverseDependencyInfo(drawing: Drawing): ReverseDependencyInfo {
    const fieldsFor = new Map<string, string[]>();
    const singleDepSort = new Map<string, string>();

    const sortDefMap = new Map<string, string>();
    for (const sortDef of drawing.sortStore.getAllSorts()) {
        const depEntries = Object.entries(sortDef.dependencies);
        if (depEntries.length !== 1) continue;
        const depSortName = depEntries[0][1];
        if (!drawing.sortStore.getSort(depSortName)) continue;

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
    for (const art of drawing.getArtefacts()) {
        if (!drawing.isLayerVisible(art.layerId)) continue;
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
