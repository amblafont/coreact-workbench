import {
    getAttributeType,
    type Artefact,
    type SortDefinition
} from '../../../index.svelte.ts';

export function getSinglePositionAttr(sortDef: SortDefinition): string | null {
    const positionAttrs = Object.entries(sortDef.attributes)
        .filter(([_, type]) => getAttributeType(type) === 'position')
        .map(([name]) => name);
    return positionAttrs.length === 1 ? positionAttrs[0] : null;
}

export function getArtefactLabel(art: Artefact): string {
    if (art.sortName === 'Equality') {
        const joined = equalityChildren(art)
            .map(c => c.data.label || c.sortName)
            .join(' = ');
        if (joined) return joined;
    }
    if (art.data.label) return art.data.label;
    return '(unnamed)';
}

export function equalityChildren(art: { dependencies: Record<string, Artefact> }): Artefact[] {
    return Object.values(art.dependencies);
}

// Sort-filter semantics for the artefact panel: empty shows only sorts used by
// the drawing, '*' shows all declared sorts (including unused ones), and any
// other text is a case-insensitive substring of the sort name. Equality is a
// built-in pseudo-sort whose artefacts are never subject to this filter.
export function sortFilterMatches(name: string, query: string, hasArtefacts: boolean): boolean {
    if (name === 'Equality') return true;
    const needle = query.trim().toLowerCase();
    if (needle === '') return hasArtefacts;
    if (needle === '*') return true;
    return name.toLowerCase().includes(needle);
}

// A sort is constructible when each of its dependency sorts already has an
// artefact in the drawing, so a draft can be filled by picking them. Sorts with
// no dependencies (including the built-in Equality sort) are always
// constructible. Chain sorts' dependencies are their extremal endpoints
// (left/right), so this naturally means a chain is constructible when the
// extremal sort is present, even if no content-sort artefact exists yet.
export function isSortConstructible(sortDef: SortDefinition, presentSorts: Set<string>): boolean {
    return Object.values(sortDef.dependencies).every(dep => presentSorts.has(dep));
}
