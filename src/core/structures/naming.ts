export interface ParsedSortName {
    structure: string;
    substructurePath: string[]; // e.g. [] for own sort, ['horizontal'] for direct, ['sub1', 'sub2'] for nested
    baseSort: string;           // e.g. 'Vertex' or 'Edge'
    localName: string;          // e.g. 'Vertex' or 'horizontal.Edge'
}

/** Canonical internal name of a structure's own sort. */
export function structureSortName(structureName: string, localSortName: string): string {
    return `${structureName}.${localSortName}`;
}

/** Canonical internal name of a substructure sort. */
export function substructureSortName(
    structureName: string,
    substructureNameOrPath: string | string[],
    baseSortName: string
): string {
    const path = Array.isArray(substructureNameOrPath)
        ? substructureNameOrPath.join('.')
        : substructureNameOrPath;
    return `${structureName}.${path}.${baseSortName}`;
}

/** Canonical internal name of a substructure rule instance. */
export function substructureRuleName(
    structureName: string,
    substructureNameOrPath: string | string[],
    baseRuleName: string
): string {
    const path = Array.isArray(substructureNameOrPath)
        ? substructureNameOrPath.join('.')
        : substructureNameOrPath;
    return `${structureName}.${path}.${baseRuleName}`;
}

/**
 * Parse a canonical sort name into structure, substructurePath, baseSort, and localName.
 * Returns null if the sort name has no structure prefix (e.g. 'Equality').
 */
export function parseCanonicalSortName(fullName: string): ParsedSortName | null {
    if (fullName === 'Equality') return null;
    const parts = fullName.split('.');
    if (parts.length < 2) return null;
    const structure = parts[0];
    const baseSort = parts[parts.length - 1];
    const substructurePath = parts.slice(1, -1);
    const localName = parts.slice(1).join('.');
    return { structure, substructurePath, baseSort, localName };
}

/** Legacy-compatible parseSubstructureSortName (3 parts: structure, substructure, baseSort). */
export function parseSubstructureSortName(fullName: string): { structure: string; substructure: string; baseSort: string } | null {
    const parsed = parseCanonicalSortName(fullName);
    if (!parsed || parsed.substructurePath.length === 0) return null;
    return {
        structure: parsed.structure,
        substructure: parsed.substructurePath.join('.'),
        baseSort: parsed.baseSort
    };
}

/**
 * Format a sort name for display in the context of the selected structure.
 * When structure S is selected:
 *   S.Vertex -> "Vertex"
 *   S.horizontal.Edge -> "horizontal.Edge"
 *   other.Vertex -> "other.Vertex"
 * When no structure is selected:
 *   keeps full canonical name.
 */
export function formatSortNameForStructure(sortName: string, selectedStructure: string | null): string {
    if (sortName === 'Equality') return 'Equality';
    const parsed = parseCanonicalSortName(sortName);
    if (!parsed) return sortName;
    if (selectedStructure && parsed.structure === selectedStructure) {
        return parsed.localName;
    }
    return sortName;
}

/**
 * Format a rule name for display in the context of the selected structure.
 */
export function formatRuleNameForStructure(ruleName: string, selectedStructure: string | null): string {
    const parts = ruleName.split('.');
    if (parts.length >= 2) {
        if (selectedStructure && parts[0] === selectedStructure) {
            return parts.slice(1).join('.');
        }
        return ruleName;
    }
    return ruleName;
}
