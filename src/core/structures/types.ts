import type { AttributeType } from '../sorts';

export interface StructureSortDecl {
    name: string;
    copyOf?: string;
    data?: Record<string, AttributeType>;
    deps?: Record<string, string>;
    equations?: string[];
}

export interface StructureSubstructureDecl {
    structure: string;
    remap?: Record<string, string>;
}

export type StructureSubstructures = Record<string, StructureSubstructureDecl>;

export interface StructureDefinition {
    name: string;
    sorts?: StructureSortDecl[];
    substructures?: StructureSubstructures;
}

export interface RuleInstanceRef {
    /** Canonical, deterministic name used for matching, proof traces and export. */
    name: string;
    /** Name shown in UI for the selected structure. */
    displayName: string;
    /** Name of the stored drawing from which this rule is instantiated. */
    sourceName: string;
    /** Structure that owns the source drawing. */
    sourceStructure?: string;
    /** Remapping details if this is a substructure rule instance. */
    substructure?: {
        structure: string;
        name: string;
        path: string[];
        source: string;
        remap: Record<string, string>;
    };
}

export interface StructureAvailability {
    ruleNames: Set<string>;
    sortNames: Set<string>;
    instances: Map<string, RuleInstanceRef>;
}

/** Normalize and validate a structure definition. */
export function normalizeStructureDefinition(def: StructureDefinition): StructureDefinition {
    if (!def || typeof def !== 'object' || Array.isArray(def)) {
        throw new Error("Consistency Check Failed: Structure definition must be an object.");
    }
    const name = typeof def.name === 'string' ? def.name.trim() : '';
    if (!name) {
        throw new Error("Consistency Check Failed: Structure name cannot be empty.");
    }
    if (name.includes('.')) {
        throw new Error("Consistency Check Failed: Structure name cannot contain dots.");
    }

    const sorts: StructureSortDecl[] = [];
    if (def.sorts !== undefined) {
        if (!Array.isArray(def.sorts)) {
            throw new Error(`Consistency Check Failed: Field 'sorts' in structure '${name}' must be an array.`);
        }
        const seenSorts = new Set<string>();
        for (const [index, rawSort] of def.sorts.entries()) {
            if (!rawSort || typeof rawSort !== 'object' || Array.isArray(rawSort)) {
                throw new Error(`Consistency Check Failed: Sort at index ${index} in structure '${name}' must be an object.`);
            }
            const sortName = typeof rawSort.name === 'string' ? rawSort.name.trim() : '';
            if (!sortName) {
                throw new Error(`Consistency Check Failed: Sort at index ${index} in structure '${name}' has empty name.`);
            }
            if (sortName.includes('.')) {
                throw new Error(`Consistency Check Failed: Sort name '${sortName}' in structure '${name}' cannot contain dots.`);
            }
            if (sortName === 'Equality') {
                throw new Error(`Consistency Check Failed: Built-in 'Equality' sort cannot be declared in structure '${name}'.`);
            }
            if (seenSorts.has(sortName)) {
                throw new Error(`Consistency Check Failed: Duplicate sort '${sortName}' in structure '${name}'.`);
            }
            seenSorts.add(sortName);

            if (rawSort.data !== undefined && (typeof rawSort.data !== 'object' || rawSort.data === null || Array.isArray(rawSort.data))) {
                throw new Error(`Consistency Check Failed: Sort '${sortName}' in structure '${name}' data must be an object.`);
            }
            if (rawSort.deps !== undefined && (typeof rawSort.deps !== 'object' || rawSort.deps === null || Array.isArray(rawSort.deps))) {
                throw new Error(`Consistency Check Failed: Sort '${sortName}' in structure '${name}' deps must be an object.`);
            }

            const copyOf = typeof rawSort.copyOf === 'string' && rawSort.copyOf.trim() ? rawSort.copyOf.trim() : undefined;
            const data = rawSort.data && typeof rawSort.data === 'object' && !Array.isArray(rawSort.data)
                ? rawSort.data as Record<string, AttributeType>
                : undefined;
            // Dependency names are resolved against the enclosing structure first
            // (see materializeStructures), so the same-structure prefix is
            // redundant. Normalize it away at ingestion so stored structures and
            // HRX exports use the local spelling consistently. Cross-structure
            // dependencies keep their prefix. `copyOf` is left untouched because
            // it is looked up directly as a canonical sort-store key.
            const deps = rawSort.deps && typeof rawSort.deps === 'object' && !Array.isArray(rawSort.deps)
                ? Object.fromEntries(
                    Object.entries(rawSort.deps as Record<string, string>).map(([key, depName]) => {
                        if (typeof depName !== 'string') return [key, depName];
                        const prefix = `${name}.`;
                        return [key, depName.startsWith(prefix) ? depName.slice(prefix.length) : depName];
                    })
                ) as Record<string, string>
                : undefined;
            const equations = Array.isArray(rawSort.equations)
                ? rawSort.equations.filter((e): e is string => typeof e === 'string')
                : undefined;

            sorts.push({
                name: sortName,
                ...(copyOf ? { copyOf } : {}),
                ...(data ? { data } : {}),
                ...(deps ? { deps } : {}),
                ...(equations ? { equations } : {})
            });
        }
    }

    let substructures: StructureSubstructures | undefined;
    if (def.substructures !== undefined) {
        if (!def.substructures || typeof def.substructures !== 'object' || Array.isArray(def.substructures)) {
            throw new Error(`Consistency Check Failed: Field 'substructures' in structure '${name}' must be an object.`);
        }
        substructures = {};
        for (const [subKey, rawSub] of Object.entries(def.substructures)) {
            const trimmedKey = subKey.trim();
            if (!trimmedKey) {
                throw new Error(`Consistency Check Failed: Substructure name in structure '${name}' cannot be empty.`);
            }
            if (trimmedKey.includes('.')) {
                throw new Error(`Consistency Check Failed: Substructure name '${trimmedKey}' in structure '${name}' cannot contain dots.`);
            }
            if (!rawSub || typeof rawSub !== 'object' || Array.isArray(rawSub)) {
                throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' in structure '${name}' must be an object.`);
            }
            const targetStructure = typeof rawSub.structure === 'string' ? rawSub.structure.trim() : '';
            if (!targetStructure) {
                throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' in structure '${name}' must specify 'structure'.`);
            }
            const remap: Record<string, string> = {};
            if (rawSub.remap && typeof rawSub.remap === 'object' && !Array.isArray(rawSub.remap)) {
                for (const [k, v] of Object.entries(rawSub.remap)) {
                    if (typeof v === 'string' && v.trim()) {
                        remap[k.trim()] = v.trim();
                    }
                }
            }
            substructures[trimmedKey] = {
                structure: targetStructure,
                remap
            };
        }
    }

    const result: StructureDefinition = { name };
    if (sorts.length > 0) result.sorts = sorts;
    if (substructures && Object.keys(substructures).length > 0) result.substructures = substructures;
    return result;
}
