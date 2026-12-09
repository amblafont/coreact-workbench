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
    /** Owning structure name, if declared within an algebraic structure. */
    structure?: string;
    /** Local sort name within its structure (e.g. 'Vertex' or 'horizontal.Edge'). */
    localName?: string;
    /** Substructure path if instantiated through a substructure, e.g. ['horizontal']. */
    substructurePath?: string[];
    /** Canonical name of the source sort if declared as copyOf. */
    copyOf?: string;
    /** Provenance when this sort was instantiated as part of a structure substructure. */
    substructureSource?: {
        structure: string;
        sort: string;
    };
    /**
     * Provenance when this sort was instantiated as part of a structure substructure (legacy).
     */
    substructureOf?: {
        structure: string;
        substructure: string;
        source: string;
    };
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
            if (!this.getSort(depSortName)) {
                throw new Error(`Consistency Check Failed: Dependency sort '${depSortName}' for dependency '${depKey}' in sort '${name}' is not defined.`);
            }
        }

        // Equations are paths through those dependencies; validate them now so
        // later artefact checks and the Rocq exporter can trust the shape.
        const parsedEquations = parseSortEquations(name, dependencies, equations, key => this.getSort(key));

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

    removeSort(name: string): boolean {
        if (name === "Equality") return false;
        return this.sorts.delete(name);
    }

    getSort(name: string): SortDefinition | undefined {
        const direct = this.sorts.get(name);
        if (direct) return direct;
        if (name.startsWith('category.')) {
            const stripped = name.slice('category.'.length);
            const found = this.sorts.get(stripped);
            if (found) return found;
        }
        if (!name.includes('.')) {
            const withPrefix = `category.${name}`;
            const found = this.sorts.get(withPrefix);
            if (found) return found;
            for (const def of this.sorts.values()) {
                if (def.localName === name || def.name.endsWith(`.${name}`)) {
                    return def;
                }
            }
        }
        return undefined;
    }

    setSortSource(name: string, source: SortSource): void {
        const def = this.getSort(name);
        if (!def) {
            throw new Error(`Consistency Check Failed: Cannot set source for unknown sort '${name}'.`);
        }
        def.source = source;
    }

    /** Replace the equations of an existing sort, validating them as on declaration. */
    setSortEquations(name: string, equations: string[]): void {
        const def = this.getSort(name);
        if (!def) {
            throw new Error(`Consistency Check Failed: Cannot set equations for unknown sort '${name}'.`);
        }
        def.equations = parseSortEquations(name, def.dependencies, equations, key => this.getSort(key));
    }

    getSortSource(name: string): SortSource | undefined {
        return this.getSort(name)?.source;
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
