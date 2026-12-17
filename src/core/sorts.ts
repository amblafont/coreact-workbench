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

/** Metadata deduced from a chain sort declaration. */
export interface ChainSortMetadata {
    /** Canonical name of the chain sort itself. */
    chainSortName: string;
    /** Canonical name of the sort whose artefacts form paths. */
    contentSortName: string;
    /** Sort of the derived `left` and `right` endpoints. */
    extremalSortName: string;
    /** Dependency key on a content artefact giving its left endpoint. */
    leftDepKey: string;
    /** Dependency key on a content artefact giving its right endpoint. */
    rightDepKey: string;
}

/** Declared part of chain metadata, before the extremal sort is deduced. */
export type ChainSortDecl = Omit<ChainSortMetadata, 'chainSortName' | 'extremalSortName'>;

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
        let expectedEndpointSort: string | null = null;
        for (const term of terms) {
            const segments = term.split(".");
            if (segments.some(segment => segment.length === 0)) {
                throw new Error(`Consistency Check Failed: Invalid dependency path '${term}' in equation '${raw}' of sort '${sortName}'.`);
            }
            if (segments.length < 2) {
                throw new Error(`Consistency Check Failed: Dependency path '${term}' in equation '${raw}' of sort '${sortName}' must have depth >= 2 (it must identify a dependency inside a dependency).`);
            }
            let currentSort: SortDefinition = { name: sortName, dependencies, attributes: {}, drawFunction: () => null, equations: [] };
            let endpointSort = "";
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
                endpointSort = depSortName;
            }
            // Endpoint may be a leaf or a structured (non-leaf) dependency.
            // Non-leaf equations imply equality of corresponding sub-dependencies.
            if (expectedEndpointSort === null) {
                expectedEndpointSort = endpointSort;
            } else if (expectedEndpointSort !== endpointSort) {
                throw new Error(`Consistency Check Failed: Equation '${raw}' of sort '${sortName}' equates paths of sorts '${expectedEndpointSort}' and '${endpointSort}'.`);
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
    /** Present when this sort is a chain sort. */
    chain?: ChainSortMetadata;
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

/**
 * Whether a sort declares a draw body. Sorts without one are structural: they
 * are recorded in drawings and export no `sorts/<Name>.js` section, so they
 * produce no visible geometry on the canvas.
 */
export function sortHasDrawingImplementation(
    sortDef: SortDefinition,
    getSort?: (sortName: string) => SortDefinition | undefined
): boolean {
    if (sortDef.chain) {
        if (getSort) {
            const content = getSort(sortDef.chain.contentSortName);
            return !!content && sortHasDrawingImplementation(content, getSort);
        }
        return true;
    }
    return !!sortDef.source && sortDef.source.drawBody.trim().length > 0;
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

/**
 * Validate a chain declaration against an already-resolved content sort.
 * The extremal sort is deduced from the content sort's left/right dependencies;
 * both must exist and point at the same sort.
 */
export function validateChainSort(
    name: string,
    dependencies: Record<string, string>,
    decl: ChainSortDecl,
    getSort: (sortName: string) => SortDefinition | undefined
): ChainSortMetadata {
    if (!decl || typeof decl !== 'object') {
        throw new Error(`Consistency Check Failed: Chain sort '${name}' has no chain declaration.`);
    }
    if (typeof decl.contentSortName !== 'string' || !decl.contentSortName) {
        throw new Error(`Consistency Check Failed: Chain sort '${name}' must name a content sort.`);
    }
    if (typeof decl.leftDepKey !== 'string' || !decl.leftDepKey || typeof decl.rightDepKey !== 'string' || !decl.rightDepKey) {
        throw new Error(`Consistency Check Failed: Chain sort '${name}' must name its 'left' and 'right' dependency keys.`);
    }
    const contentSort = getSort(decl.contentSortName);
    if (!contentSort) {
        throw new Error(`Consistency Check Failed: Content sort '${decl.contentSortName}' for chain sort '${name}' is not defined.`);
    }
    const leftSort = contentSort.dependencies[decl.leftDepKey];
    const rightSort = contentSort.dependencies[decl.rightDepKey];
    if (!leftSort || !rightSort) {
        throw new Error(`Consistency Check Failed: Content sort '${decl.contentSortName}' is missing dependency '${!leftSort ? decl.leftDepKey : decl.rightDepKey}' required by chain sort '${name}'.`);
    }
    if (leftSort !== rightSort) {
        throw new Error(`Consistency Check Failed: Chain sort '${name}' requires content dependencies '${decl.leftDepKey}' and '${decl.rightDepKey}' to have the same extremal sort, got '${leftSort}' and '${rightSort}'.`);
    }
    if (dependencies.left !== leftSort || dependencies.right !== rightSort) {
        throw new Error(`Consistency Check Failed: Chain sort '${name}' must declare derived dependencies 'left' and 'right' of sort '${leftSort}'.`);
    }
    return {
        chainSortName: name,
        contentSortName: contentSort.name,
        extremalSortName: leftSort,
        leftDepKey: decl.leftDepKey,
        rightDepKey: decl.rightDepKey
    };
}

/**
 * Derive the data attributes of a chain sort from its content sort.
 *
 * A chain artefact is drawn as a content artefact, so it exposes the same data
 * fields. `relativePosition` fields are the one exception: their target names a
 * dependency of the content sort, while a chain sort only has `left` and
 * `right`. Targets naming the content sort's left/right dependency keys are
 * remapped accordingly; any other target is a consistency error.
 */
export function deriveChainAttributes(
    contentSort: SortDefinition,
    chainMeta: ChainSortMetadata
): Record<string, AttributeType> {
    const attributes: Record<string, AttributeType> = {};
    for (const [attrName, attrType] of Object.entries(contentSort.attributes)) {
        const relative = getRelativePositionMeta(attrType);
        if (!relative) {
            attributes[attrName] = typeof attrType === 'string' ? attrType : { ...attrType };
            continue;
        }
        const parts = relative.target.split('.');
        const depKey = parts[0];
        let remappedDepKey: string;
        if (depKey === chainMeta.leftDepKey) {
            remappedDepKey = 'left';
        } else if (depKey === chainMeta.rightDepKey) {
            remappedDepKey = 'right';
        } else {
            throw new Error(`Consistency Check Failed: Chain sort '${chainMeta.chainSortName}' cannot inherit relativePosition attribute '${attrName}' targeting content dependency '${depKey}'; only '${chainMeta.leftDepKey}' and '${chainMeta.rightDepKey}' map to chain dependencies 'left' and 'right'.`);
        }
        attributes[attrName] = {
            ...relative,
            target: [remappedDepKey, ...parts.slice(1)].join('.')
        };
    }
    return attributes;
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

    private makeChainDrawFunction(meta: ChainSortMetadata): (data: any, context: D3Context) => D3Context | null {
        return (data: any, context: D3Context): D3Context | null => {
            const contentSort = this.getSort(meta.contentSortName);
            if (!contentSort) return null;
            const leftData = data.left ?? data[meta.leftDepKey];
            const rightData = data.right ?? data[meta.rightDepKey];
            if (!leftData || !rightData) return null;
            const contentData = withSliderDefaults(contentSort, {
                ...data,
                [meta.leftDepKey]: leftData,
                [meta.rightDepKey]: rightData
            });
            return contentSort.drawFunction(contentData, context);
        };
    }

    private makeChainInitContext(meta: ChainSortMetadata): (context: D3Context) => void {
        return (context: D3Context): void => {
            const contentSort = this.getSort(meta.contentSortName);
            if (contentSort?.initContext) {
                contentSort.initContext(context);
            }
        };
    }

    private validateAttributes(
        name: string,
        dependencies: Record<string, string>,
        attributes: Record<string, AttributeType>
    ): void {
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
    }

    newSort(
        name: string,
        dependencies: Record<string, string>,
        attributes: Record<string, AttributeType>,
        drawFunction: (data: any, context: D3Context) => D3Context | null,
        initContext?: (context: D3Context) => void,
        equations: string[] = [],
        chain?: ChainSortDecl
    ): this {
        if (this.sorts.has(name)) {
            throw new Error(`Consistency Check Failed: Sort '${name}' is already defined.`);
        }

        let chainMetadata: ChainSortMetadata | undefined;
        if (chain) {
            if (equations.length > 0) {
                throw new Error(`Consistency Check Failed: Chain sort '${name}' cannot declare equations.`);
            }
            chainMetadata = validateChainSort(name, dependencies, chain, key => this.getSort(key));
        }

        let effectiveDrawFunction = drawFunction;
        let effectiveInitContext = initContext;
        if (chainMetadata) {
            effectiveDrawFunction = this.makeChainDrawFunction(chainMetadata);
            if (!effectiveInitContext) {
                effectiveInitContext = this.makeChainInitContext(chainMetadata);
            }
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

        // Chain sorts inherit their data fields from the content sort. Keep the
        // invariant here as well so direct `newSort` callers cannot bypass it.
        const effectiveAttributes = chainMetadata
            ? deriveChainAttributes(this.getSort(chainMetadata.contentSortName)!, chainMetadata)
            : attributes;
        this.validateAttributes(name, dependencies, effectiveAttributes);

        this.sorts.set(name, {
            name,
            dependencies,
            attributes: effectiveAttributes,
            drawFunction: effectiveDrawFunction,
            initContext: effectiveInitContext,
            equations: parsedEquations,
            ...(chainMetadata ? { chain: chainMetadata } : {})
        });

        return this; // Enable chaining
    }

    removeSort(name: string): boolean {
        if (name === "Equality") return false;
        return this.sorts.delete(name);
    }

    getSort(name: string): SortDefinition | undefined {
        return this.sorts.get(name);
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
        if (def.chain && equations.length > 0) {
            throw new Error(`Consistency Check Failed: Chain sort '${name}' cannot declare equations.`);
        }
        def.equations = parseSortEquations(name, def.dependencies, equations, key => this.getSort(key));
    }

    /** Set or refresh the chain metadata of an existing sort. */
    setSortChain(name: string, decl: ChainSortDecl): void {
        const def = this.getSort(name);
        if (!def) {
            throw new Error(`Consistency Check Failed: Cannot set chain metadata for unknown sort '${name}'.`);
        }
        def.chain = validateChainSort(name, def.dependencies, decl, key => this.getSort(key));
        def.attributes = deriveChainAttributes(this.getSort(def.chain.contentSortName)!, def.chain);
        this.validateAttributes(name, def.dependencies, def.attributes);
        def.drawFunction = this.makeChainDrawFunction(def.chain);
        if (!def.initContext) {
            def.initContext = this.makeChainInitContext(def.chain);
        }
    }

    /** Refresh every chain sort's attributes from its content sort. */
    resyncChainAttributes(): void {
        for (const def of this.sorts.values()) {
            if (!def.chain) continue;
            const contentSort = this.getSort(def.chain.contentSortName);
            if (!contentSort) {
                throw new Error(`Consistency Check Failed: Content sort '${def.chain.contentSortName}' for chain sort '${def.name}' is not defined.`);
            }
            const attributes = deriveChainAttributes(contentSort, def.chain);
            this.validateAttributes(def.name, def.dependencies, attributes);
            def.attributes = attributes;
        }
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
