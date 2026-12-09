import type { AttributeType } from '../core/sorts';
import type { StructureDefinition } from '../core/structures';
import { normalizeStructureDefinition } from '../core/structures';
import type { SavedDrawing } from '../core/drawingStore';

export interface HrxSortRecord {
    name: string;
    copyOf?: string;
    structureName: string;
    localName: string;
    data?: Record<string, AttributeType>;
    deps?: Record<string, string>;
    equations?: string[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parseJsonSection(text: string, path: string): unknown {
    try {
        return JSON.parse(text);
    } catch (err) {
        throw new Error(`Consistency Check Failed: Invalid JSON in HRX section '${path}': ${(err as Error).message}`);
    }
}

export function stable(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(stable).join(',')}]`;
    }
    if (isRecord(value)) {
        return `{${Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
            .join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/** Parse equations into canonical path keys. */
export function parseEquationPaths(equations: string[], sortName: string): string[][] {
    return equations.map(raw => {
        const terms = raw.split('=').map(term => term.trim());
        if (terms.length < 2 || terms.some(term => term.length === 0)) {
            throw new Error(`Consistency Check Failed: Invalid equation '${raw}' in sort '${sortName}'.`);
        }
        return terms.map(term => {
            const segments = term.split('.');
            if (segments.some(segment => segment.length === 0)) {
                throw new Error(`Consistency Check Failed: Invalid dependency path '${term}' in equation '${raw}' of sort '${sortName}'.`);
            }
            return JSON.stringify(segments);
        });
    });
}

export function canonicalizePaths(equations: string[][][]): string[][] {
    return equations.map(paths => paths.map(path => JSON.stringify(path)));
}

export function equationClasses(equations: string[][]): string[][] {
    const parent = new Map<string, string>();
    const find = (key: string): string => {
        const current = parent.get(key);
        if (current === undefined) {
            parent.set(key, key);
            return key;
        }
        if (current === key) return key;
        const root = find(current);
        parent.set(key, root);
        return root;
    };

    for (const paths of equations) {
        if (paths.length === 0) continue;
        const first = find(paths[0]);
        for (let i = 1; i < paths.length; i++) {
            const root = find(paths[i]);
            if (root !== first) parent.set(root, first);
        }
    }

    const groups = new Map<string, string[]>();
    for (const key of parent.keys()) {
        const root = find(key);
        const group = groups.get(root) ?? [];
        group.push(key);
        groups.set(root, group);
    }
    return Array.from(groups.values())
        .map(group => group.sort())
        .sort((a, b) => stable(a).localeCompare(stable(b)));
}

export function classesEqual(left: string[][], right: string[][]): boolean {
    return left.length === right.length && left.every((entry, index) => stable(entry) === stable(right[index]));
}

export function classesAreWeaker(imported: string[][], existing: string[][]): boolean {
    const existingSets = existing.map(entry => new Set(entry));
    return imported.every(entry => existingSets.some(set => entry.every(path => set.has(path))));
}

export function relativeSectionPaths(sections: Map<string, string>, prefix: string): string[] {
    return Array.from(sections.keys())
        .filter(path => path.startsWith(prefix) && path.endsWith('.js') && path.length > prefix.length + 3)
        .sort();
}

export function parseStructureRecords(text: string): StructureDefinition[] {
    const parsed = parseJsonSection(text, 'structures.json');
    if (!Array.isArray(parsed)) {
        throw new Error('Consistency Check Failed: HRX section structures.json must contain an array.');
    }
    const names = new Set<string>();
    return parsed.map((item, index) => {
        if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim()) {
            throw new Error(`Consistency Check Failed: Invalid structure record at index ${index} in structures.json.`);
        }
        const normalized = normalizeStructureDefinition(item as unknown as StructureDefinition);
        if (names.has(normalized.name)) {
            throw new Error(`Consistency Check Failed: Duplicate structure '${normalized.name}' in structures.json.`);
        }
        names.add(normalized.name);
        return normalized;
    });
}

export function parseSortRecords(text: string): HrxSortRecord[] {
    const parsed = parseJsonSection(text, 'sorts.json');
    if (!Array.isArray(parsed)) {
        throw new Error('Consistency Check Failed: HRX section sorts.json must contain an array.');
    }
    return parsed.map((item, index) => {
        if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim()) {
            throw new Error(`Consistency Check Failed: Invalid sort record at index ${index} in sorts.json.`);
        }
        const name = item.name.trim();
        if ('copyOf' in item) {
            throw new Error(`Consistency Check Failed: Sort '${name}' uses obsolete 'copyOf'; use structure substructures instead.`);
        }
        const data = item.data === undefined ? {} : item.data;
        if (!isRecord(data) || !isRecord(item.deps)) {
            throw new Error(`Consistency Check Failed: Sort '${name}' must have an object 'deps' field and, if present, an object 'data' field.`);
        }
        for (const [depKey, depSort] of Object.entries(item.deps)) {
            if (typeof depSort !== 'string') {
                throw new Error(`Consistency Check Failed: Dependency '${depKey}' of sort '${name}' must name a sort.`);
            }
        }
        const equations = item.equations ?? [];
        if (!Array.isArray(equations) || equations.some(equation => typeof equation !== 'string')) {
            throw new Error(`Consistency Check Failed: Field 'equations' of sort '${name}' must be an array of strings.`);
        }
        return {
            name,
            structureName: '',
            localName: name,
            data: data as Record<string, AttributeType>,
            deps: item.deps as Record<string, string>,
            equations: equations as string[]
        };
    });
}

export function importedDrawingList(payload: unknown): unknown[] {
    return isRecord(payload) && Array.isArray(payload.drawings) ? payload.drawings : [payload];
}

/** Localize a saved drawing's names for storage in `<structure>/drawings.json`. */
export function localizeSavedDrawingForStructure(
    saved: SavedDrawing,
    structureName: string
): SavedDrawing {
    const prefix = `${structureName}.`;
    const localName = saved.name.startsWith(prefix) ? saved.name.slice(prefix.length) : saved.name;
    const parentName = saved.parentName && saved.parentName.startsWith(prefix)
        ? saved.parentName.slice(prefix.length)
        : saved.parentName;

    const artefacts = saved.artefacts.map(art => {
        let sortName = art.sortName;
        if (sortName.startsWith(prefix)) {
            sortName = sortName.slice(prefix.length);
        }
        return { ...art, sortName };
    });

    let proofTrace = saved.proofTrace;
    if (proofTrace) {
        const localizeRule = (r: string) => r.startsWith(prefix) ? r.slice(prefix.length) : r;
        proofTrace = {
            ...proofTrace,
            drawingName: localizeRule(proofTrace.drawingName),
            usedRuleNames: proofTrace.usedRuleNames.map(localizeRule),
            steps: proofTrace.steps.map(step => {
                if (step.kind === 'ruleApply') {
                    return {
                        ...step,
                        ruleName: localizeRule(step.ruleName),
                        hostActiveName: localizeRule(step.hostActiveName)
                    };
                }
                return step;
            })
        };
    }

    return {
        ...saved,
        name: localName,
        parentName,
        artefacts,
        proofTrace
    };
}

/** Canonicalize a saved drawing read from `<structure>/drawings.json`. */
export function canonicalizeSavedDrawingForStructure(
    raw: SavedDrawing,
    structureName: string
): SavedDrawing {
    const prefix = `${structureName}.`;
    const canonicalName = raw.name.startsWith(prefix) ? raw.name : `${prefix}${raw.name}`;
    const parentName = raw.parentName
        ? (raw.parentName.startsWith(prefix) ? raw.parentName : `${prefix}${raw.parentName}`)
        : undefined;

    const artefacts = raw.artefacts.map(art => {
        let sortName = art.sortName;
        if (sortName !== 'Equality' && !sortName.startsWith(prefix)) {
            sortName = `${prefix}${sortName}`;
        }
        return { ...art, sortName };
    });

    let proofTrace = raw.proofTrace;
    if (proofTrace) {
        const canonicalizeRule = (r: string) => (r.startsWith(prefix) || r === 'Equality') ? r : `${prefix}${r}`;
        proofTrace = {
            ...proofTrace,
            drawingName: canonicalizeRule(proofTrace.drawingName),
            usedRuleNames: proofTrace.usedRuleNames.map(canonicalizeRule),
            steps: proofTrace.steps.map(step => {
                if (step.kind === 'ruleApply') {
                    return {
                        ...step,
                        ruleName: canonicalizeRule(step.ruleName),
                        hostActiveName: canonicalizeRule(step.hostActiveName)
                    };
                }
                return step;
            })
        };
    }

    return {
        ...raw,
        name: canonicalName,
        parentName,
        structureName,
        artefacts,
        proofTrace
    };
}
