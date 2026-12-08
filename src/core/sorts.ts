import type { D3Context } from '../types';
import type { HrxModuleSource } from '../hrx/moduleRuntime';
import { SvelteMap } from 'svelte/reactivity';

export interface SliderAttribute {
    type: "slider";
    min: number;
    max: number;
    default: number;
}

export interface RelativePositionAttribute {
    type: "relativePosition";
    target: string; // "depKey.positionAttr" e.g. "source.position"
}

export type AttributeType = "number" | "string" | "boolean" | "position" | SliderAttribute | RelativePositionAttribute;

export function getAttributeType(at: AttributeType): string {
    return typeof at === "string" ? at : at.type;
}

export function getSliderMeta(at: AttributeType): SliderAttribute | null {
    return typeof at !== "string" && at.type === "slider" ? at : null;
}

export function getRelativePositionMeta(at: AttributeType): RelativePositionAttribute | null {
    return typeof at !== "string" && at.type === "relativePosition" ? at : null;
}

export interface SortSource {
    /** JS body written to `sorts/<Name>.js` on HRX export. */
    drawBody: string;
    /** Module names parsed from `//!Require` directives in `drawBody`. */
    requires: string[];
}

/**
 * An equality between dependency paths of a sort.
 *
 * `paths` is a list because equality artefacts are n-ary: every path in the
 * list denotes an artefact that must be provably equal to the first one.
 */
export interface SortEquation {
    paths: string[][];
    /** Original declaration, kept for diagnostics and HRX round-trips. */
    raw: string;
}

/** Parse and validate the equations declared by a sort. */
export function parseSortEquations(
    sortName: string,
    dependencies: Record<string, string>,
    equations: string[],
    getSort: (name: string) => SortDefinition | undefined
): SortEquation[] {
    return equations.map((raw, index) => {
        if (typeof raw !== "string") {
            throw new Error(`Consistency Check Failed: Equation ${index + 1} of sort '${sortName}' is not a string.`);
        }
        const terms = raw.split("=").map(term => term.trim());
        if (terms.length < 2 || terms.some(term => term.length === 0)) {
            throw new Error(`Consistency Check Failed: Invalid equation '${raw}' in sort '${sortName}'; expected 'path = path'.`);
        }

        const paths: string[][] = [];
        let expectedLeafSort: string | null = null;
        for (const term of terms) {
            const segments = term.split(".");
            if (segments.some(segment => segment.length === 0)) {
                throw new Error(`Consistency Check Failed: Invalid dependency path '${term}' in equation '${raw}' of sort '${sortName}'.`);
            }
            let currentSort: SortDefinition = { name: sortName, dependencies, attributes: {}, drawFunction: () => null, equations: [] };
            let leafSort = "";
            for (const segment of segments) {
                const depSortName = currentSort.dependencies[segment];
                if (!depSortName) {
                    throw new Error(`Consistency Check Failed: Dependency path '${term}' in equation '${raw}' of sort '${sortName}' references unknown dependency '${segment}'.`);
                }
                const depSort = getSort(depSortName);
                if (!depSort) {
                    throw new Error(`Consistency Check Failed: Dependency path '${term}' in equation '${raw}' of sort '${sortName}' references undefined sort '${depSortName}'.`);
                }
                currentSort = depSort;
                leafSort = depSortName;
            }
            // Only leaf paths (depth >= 2) can be identified with a variable in
            // the Rocq header; direct dependencies are their own binders.
            if (segments.length < 2 || Object.keys(currentSort.dependencies).length > 0) {
                throw new Error(`Consistency Check Failed: Dependency path '${term}' in equation '${raw}' of sort '${sortName}' must end at a dependency with no dependencies of its own.`);
            }
            if (expectedLeafSort === null) {
                expectedLeafSort = leafSort;
            } else if (expectedLeafSort !== leafSort) {
                throw new Error(`Consistency Check Failed: Equation '${raw}' of sort '${sortName}' equates paths of sorts '${expectedLeafSort}' and '${leafSort}'.`);
            }
            paths.push(segments);
        }
        return { paths, raw };
    });
}

export interface SortDefinition {
    name: string;
    dependencies: Record<string, string>;
    attributes: Record<string, AttributeType>;
    drawFunction: (data: any, context: D3Context) => D3Context | null; // Now returns the element
    initContext?: (context: D3Context) => void;
    /** Equalities that the artefact's dependency paths must satisfy. */
    equations: SortEquation[];
    /** Source text for HRX export; absent for sorts without a known source. */
    source?: SortSource;
    /**
     * Set for a sort declared as a copy of another sort. The definition is
     * materialized eagerly, but HRX export keeps this shorthand instead of
     * emitting a derived `sorts/<Name>.js`.
     */
    copyOf?: { source: string; remap: Record<string, string> };
}

/** Return a remap with its keys sorted, rejecting non-string entries. */
export function normalizeSortRemap(remap: Record<string, string>): Record<string, string> {
    if (!remap || typeof remap !== "object" || Array.isArray(remap)) {
        throw new Error("Consistency Check Failed: A sort remap must be an object of sort names.");
    }
    const normalized: Record<string, string> = {};
    for (const key of Object.keys(remap).sort()) {
        const value = remap[key];
        if (typeof key !== "string" || !key.trim() || typeof value !== "string" || !value.trim()) {
            throw new Error("Consistency Check Failed: A sort remap must map non-empty sort names to non-empty sort names.");
        }
        normalized[key] = value;
    }
    return normalized;
}

/** Apply a sort remap to a sort name, leaving unmapped sorts untouched. */
export function remapSortName(sortName: string, remap: Record<string, string> | undefined): string {
    return remap && Object.prototype.hasOwnProperty.call(remap, sortName)
        ? remap[sortName]
        : sortName;
}

/**
 * Fill in the declared `default` of every slider attribute missing from `data`.
 * Only sliders carry a default in their type, so other absent attributes are
 * left absent and still rejected by `newArtefact`. Copy-on-write: `data` is
 * returned untouched when nothing needs filling, and is never mutated.
 */
export function withSliderDefaults(sortDef: SortDefinition, data: Record<string, any>): Record<string, any> {
    let filled: Record<string, any> | null = null;
    for (const [attrName, attrType] of Object.entries(sortDef.attributes)) {
        if (data[attrName] !== undefined) continue;
        const meta = getSliderMeta(attrType);
        if (!meta) continue;
        if (!filled) filled = { ...data };
        filled[attrName] = meta.default;
    }
    return filled ?? data;
}

export class SortStore {
    private sorts = new SvelteMap<string, SortDefinition>();
    private modules = new Map<string, HrxModuleSource>();

    constructor() {
        this.registerBuiltInSorts();
    }

    private registerBuiltInSorts(): void {
        this.sorts.set("Equality", {
            name: "Equality",
            dependencies: {},
            attributes: {},
            drawFunction: () => null,
            equations: []
        });
    }

    getAllSorts(): SortDefinition[] {
        return Array.from(this.sorts.values());
    }

    /**
     * The sorts in the order they were declared, excluding the built-in
     * `Equality` pseudo-sort.
     *
     * This order is dependency-respecting by construction: `newSort` refuses to
     * declare a sort before its dependencies, so a sort's dependencies are always
     * earlier in this list. Callers may treat it as the order in which sorts are
     * emitted, both for the preamble and for grouping a layer's binders.
     */
    getSortNames(): string[] {
        return Array.from(this.sorts.values())
            .filter(def => def.name !== "Equality")
            .map(def => def.name);
    }

    newSort(
        name: string,
        dependencies: Record<string, string>,
        attributes: Record<string, AttributeType>,
        drawFunction: (data: any, context: D3Context) => D3Context | null,
        initContext?: (context: D3Context) => void,
        equations: string[] = []
    ): this {
        if (this.sorts.has(name)) {
            throw new Error(`Consistency Check Failed: Sort '${name}' is already defined.`);
        }

        // Consistency check: all dependencies must be already defined sorts.
        // This is load-bearing, not just validation: it is what makes
        // `getSortNames()` a dependency-respecting order, which the exporters and
        // the rule matcher both rely on.
        for (const [depKey, depSortName] of Object.entries(dependencies)) {
            if (!this.sorts.has(depSortName)) {
                throw new Error(`Consistency Check Failed: Dependency sort '${depSortName}' for dependency '${depKey}' in sort '${name}' is not defined.`);
            }
        }

        // Equations are paths through those dependencies; validate them now so
        // later artefact checks and the Rocq exporter can trust the shape.
        const parsedEquations = parseSortEquations(name, dependencies, equations, key => this.sorts.get(key));

        // Validate attribute types
        const validTypeNames = ["number", "string", "boolean", "position", "slider", "relativePosition"];
        for (const [attrName, attrType] of Object.entries(attributes)) {
            const typeName = getAttributeType(attrType);
            if (!validTypeNames.includes(typeName)) {
                throw new Error(`Consistency Check Failed: Invalid attribute type '${typeName}' for attribute '${attrName}' in sort '${name}'.`);
            }
            if (typeName === "slider") {
                const meta = getSliderMeta(attrType);
                if (!meta || typeof meta.min !== "number" || typeof meta.max !== "number" || typeof meta.default !== "number") {
                    throw new Error(`Consistency Check Failed: Slider attribute '${attrName}' in sort '${name}' must have numeric min, max, and default.`);
                }
            }
            if (typeName === "relativePosition") {
                const meta = getRelativePositionMeta(attrType);
                if (!meta || typeof meta.target !== "string") {
                    throw new Error(`Consistency Check Failed: relativePosition attribute '${attrName}' in sort '${name}' must have a string 'target' field.`);
                }
                const parts = meta.target.split(".");
                if (parts.length !== 2 || !parts[0] || !parts[1]) {
                    throw new Error(`Consistency Check Failed: relativePosition attribute '${attrName}' target '${meta.target}' must be in 'depKey.positionAttr' format.`);
                }
                const [depKey] = parts;
                const depSortName = dependencies[depKey];
                if (!depSortName) {
                    throw new Error(`Consistency Check Failed: relativePosition attribute '${attrName}' target references unknown dependency '${depKey}' in sort '${name}'.`);
                }
                const depSortDef = this.sorts.get(depSortName);
                if (!depSortDef) {
                    throw new Error(`Consistency Check Failed: relativePosition attribute '${attrName}' target references dependency sort '${depSortName}' which is not defined.`);
                }
                const depAttrType = depSortDef.attributes[parts[1]];
                const depTypeName = getAttributeType(depAttrType);
                if (depTypeName !== "position" && depTypeName !== "relativePosition") {
                    throw new Error(`Consistency Check Failed: relativePosition attribute '${attrName}' target field '${parts[1]}' in dependency sort '${depSortName}' is not of type 'position'.`);
                }
            }
        }

        this.sorts.set(name, {
            name,
            dependencies,
            attributes,
            drawFunction,
            initContext,
            equations: parsedEquations
        });

        return this; // Enable chaining
    }

    /**
     * Declare `name` as a copy of an existing sort. The copy is materialized
     * immediately (attributes, dependencies, equations, draw function and
     * source), and keeps its provenance so HRX export can emit shorthand.
     */
    newSortCopy(name: string, sourceName: string, remap: Record<string, string> = {}): this {
        if (this.sorts.has(name)) {
            throw new Error(`Consistency Check Failed: Sort '${name}' is already defined.`);
        }
        if (sourceName === "Equality") {
            throw new Error("Consistency Check Failed: The built-in Equality sort cannot be copied.");
        }
        const source = this.sorts.get(sourceName);
        if (!source) {
            throw new Error(`Consistency Check Failed: Cannot copy unknown sort '${sourceName}'.`);
        }
        const normalizedRemap = normalizeSortRemap(remap);
        const dependencySorts = new Set(Object.values(source.dependencies));
        for (const key of Object.keys(normalizedRemap)) {
            if (!dependencySorts.has(key)) {
                throw new Error(`Consistency Check Failed: Remap key '${key}' is not a dependency sort of '${sourceName}'.`);
            }
        }
        for (const target of Object.values(normalizedRemap)) {
            if (!this.sorts.has(target)) {
                throw new Error(`Consistency Check Failed: Remap target sort '${target}' is not defined.`);
            }
        }

        const dependencies: Record<string, string> = {};
        for (const [depKey, depSortName] of Object.entries(source.dependencies)) {
            dependencies[depKey] = remapSortName(depSortName, normalizedRemap);
        }

        this.newSort(
            name,
            dependencies,
            JSON.parse(JSON.stringify(source.attributes)) as Record<string, AttributeType>,
            source.drawFunction,
            source.initContext,
            source.equations.map(equation => equation.raw)
        );
        const definition = this.sorts.get(name)!;
        definition.copyOf = { source: sourceName, remap: normalizedRemap };
        if (source.source) {
            definition.source = {
                drawBody: source.source.drawBody,
                requires: [...source.source.requires]
            };
        }
        return this;
    }

    getSort(name: string): SortDefinition | undefined {
        return this.sorts.get(name);
    }

    setSortSource(name: string, source: SortSource): void {
        const def = this.sorts.get(name);
        if (!def) {
            throw new Error(`Consistency Check Failed: Cannot set source for unknown sort '${name}'.`);
        }
        def.source = source;
    }

    /** Replace the equations of an existing sort, validating them as on declaration. */
    setSortEquations(name: string, equations: string[]): void {
        const def = this.sorts.get(name);
        if (!def) {
            throw new Error(`Consistency Check Failed: Cannot set equations for unknown sort '${name}'.`);
        }
        def.equations = parseSortEquations(name, def.dependencies, equations, key => this.sorts.get(key));
    }

    getSortSource(name: string): SortSource | undefined {
        return this.sorts.get(name)?.source;
    }

    registerModuleSource(name: string, source: HrxModuleSource): void {
        this.modules.set(name, source);
    }

    getModuleSource(name: string): HrxModuleSource | undefined {
        return this.modules.get(name);
    }

    getAllModuleSources(): Map<string, HrxModuleSource> {
        return new Map(this.modules);
    }

    clear(): void {
        this.sorts.clear();
        this.modules.clear();
        this.registerBuiltInSorts();
    }
}

/**
 * A sort's position in `SortStore.getSortNames()`. Every dependency of a sort is
 * declared before that sort, so comparing ranks also compares dependency order: an
 * artefact never has the same rank as an artefact it depends on.
 */
export function sortRankMap(sortStore: SortStore): Map<string, number> {
    const rank = new Map<string, number>();
    sortStore.getSortNames().forEach((name, i) => rank.set(name, i));
    return rank;
}
