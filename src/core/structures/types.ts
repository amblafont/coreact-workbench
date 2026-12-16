import type { AttributeType } from '../sorts';

/** Declaration of a chain sort: the extremal sort is deduced, not declared. */
export interface StructureChainDecl {
    content: string;
    left: string;
    right: string;
}

export interface StructureSortDecl {
    name: string;
    copyOf?: string;
    data?: Record<string, AttributeType>;
    deps?: Record<string, string>;
    equations?: string[];
    chain?: StructureChainDecl;
}

export interface StructureSubstructureDecl {
    /** Target structure name. Required for normal substructures; inferred from the base for displayedOver. */
    structure?: string;
    remap?: Record<string, string>;
    /** Sibling substructure key this substructure is displayed over. */
    displayedOver?: string;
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
        /** For displayed-over substructures: the sibling base substructure key. */
        displayedOver?: string;
        /** For displayed-over substructures: remap from target sort names to base-side sort names. */
        baseRemap?: Record<string, string>;
        /** For displayed-over substructures: sort names that belong to the displayed target mapping. */
        displayedSortNames?: string[];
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

            let chain: StructureChainDecl | undefined;
            if (rawSort.chain !== undefined) {
                for (const forbidden of ['deps', 'equations', 'data', 'copyOf'] as const) {
                    if (rawSort[forbidden] !== undefined) {
                        throw new Error(`Consistency Check Failed: Chain sort '${sortName}' in structure '${name}' cannot declare '${forbidden}'; only 'name' and 'chain' are allowed.`);
                    }
                }
                if (!rawSort.chain || typeof rawSort.chain !== 'object' || Array.isArray(rawSort.chain)) {
                    throw new Error(`Consistency Check Failed: Chain sort '${sortName}' in structure '${name}' chain must be an object.`);
                }
                const rawChain = rawSort.chain as unknown as Record<string, unknown>;
                const content = typeof rawChain.content === 'string' ? rawChain.content.trim() : '';
                const left = typeof rawChain.left === 'string' ? rawChain.left.trim() : '';
                const right = typeof rawChain.right === 'string' ? rawChain.right.trim() : '';
                if (!content || !left || !right) {
                    throw new Error(`Consistency Check Failed: Chain sort '${sortName}' in structure '${name}' requires non-empty 'content', 'left' and 'right' fields.`);
                }
                const prefix = `${name}.`;
                chain = { content: content.startsWith(prefix) ? content.slice(prefix.length) : content, left, right };
            }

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
                ...(equations ? { equations } : {}),
                ...(chain ? { chain } : {})
            });
        }
    }

    let substructures: StructureSubstructures | undefined;
    if (def.substructures !== undefined) {
        if (!def.substructures || typeof def.substructures !== 'object' || Array.isArray(def.substructures)) {
            throw new Error(`Consistency Check Failed: Field 'substructures' in structure '${name}' must be an object.`);
        }
        substructures = {};
        // First pass: collect raw keys and normalize basic fields (no displayedOver inference yet).
        const rawEntries = new Map<string, { targetStructure: string; remap: Record<string, string>; displayedOver?: string }>();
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
            const displayedOver = typeof rawSub.displayedOver === 'string' && rawSub.displayedOver.trim()
                ? rawSub.displayedOver.trim()
                : undefined;
            const remap: Record<string, string> = {};
            if (rawSub.remap && typeof rawSub.remap === 'object' && !Array.isArray(rawSub.remap)) {
                for (const [k, v] of Object.entries(rawSub.remap)) {
                    if (typeof v === 'string' && v.trim()) {
                        remap[k.trim()] = v.trim();
                    }
                }
            }
            if (displayedOver) {
                if (Object.keys(remap).length > 0) {
                    throw new Error(`Consistency Check Failed: Displayed substructure '${trimmedKey}' in structure '${name}' cannot declare 'remap' (v1).`);
                }
                if (displayedOver === trimmedKey) {
                    throw new Error(`Consistency Check Failed: Displayed substructure '${trimmedKey}' in structure '${name}' cannot be displayed over itself.`);
                }
                if (!targetStructure) {
                    // inferred later
                }
            } else if (!targetStructure) {
                throw new Error(`Consistency Check Failed: Substructure '${trimmedKey}' in structure '${name}' must specify 'structure'.`);
            }
            rawEntries.set(trimmedKey, { targetStructure, remap, displayedOver });
        }

        // Second pass: infer structure for displayedOver from base sibling.
        for (const [trimmedKey, entry] of rawEntries.entries()) {
            let targetStructure = entry.targetStructure;
            if (entry.displayedOver) {
                const base = rawEntries.get(entry.displayedOver);
                if (!base) {
                    throw new Error(`Consistency Check Failed: Displayed substructure '${trimmedKey}' in structure '${name}' refers to missing sibling substructure '${entry.displayedOver}'.`);
                }
                // Infer from base. Base may itself be displayedOver; resolve transitively but guard cycles.
                const seen = new Set<string>();
                let cur: typeof entry | undefined = base;
                let inferred = base.targetStructure;
                while (cur && !inferred && cur.displayedOver) {
                    if (seen.has(entry.displayedOver)) break;
                    if (seen.has(cur.displayedOver)) {
                        throw new Error(`Consistency Check Failed: Cyclic displayedOver dependency involving substructure '${cur.displayedOver}' in structure '${name}'.`);
                    }
                    seen.add(cur.displayedOver);
                    cur = rawEntries.get(cur.displayedOver);
                    inferred = cur?.targetStructure ?? '';
                }
                // A small fixed-point resolution for chains where base is displayedOver declared after.
                if (!inferred) {
                    const resolve = (key: string, stack: Set<string>): string => {
                        const e = rawEntries.get(key);
                        if (!e) return '';
                        if (e.targetStructure) return e.targetStructure;
                        if (!e.displayedOver) return '';
                        if (stack.has(key)) {
                            throw new Error(`Consistency Check Failed: Cyclic displayedOver dependency involving substructure '${key}' in structure '${name}'.`);
                        }
                        stack.add(key);
                        const res = resolve(e.displayedOver, stack);
                        stack.delete(key);
                        return res;
                    };
                    inferred = resolve(entry.displayedOver, new Set([trimmedKey]));
                }
                if (!inferred) {
                    throw new Error(`Consistency Check Failed: Cannot infer target structure for displayed substructure '${trimmedKey}' in structure '${name}' (base '${entry.displayedOver}' has no structure).`);
                }
                targetStructure = inferred;
            }
            const normalizedDecl: StructureSubstructureDecl = {
                structure: targetStructure,
                remap: entry.remap
            };
            if (entry.displayedOver) {
                normalizedDecl.displayedOver = entry.displayedOver;
            }
            substructures[trimmedKey] = normalizedDecl;
        }
    }

    const result: StructureDefinition = { name };
    if (sorts.length > 0) result.sorts = sorts;
    if (substructures && Object.keys(substructures).length > 0) result.substructures = substructures;
    return result;
}
