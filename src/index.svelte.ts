import type { D3Context } from './types';
import type { HrxModuleSource } from './hrx/moduleRuntime';
import { SvelteMap } from 'svelte/reactivity';
import { normalizeProofTrace, proofTracesEqual } from './proof_trace';
import type { ProofTrace } from './proof_trace';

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

/** Resolve a dependency path (e.g. `["1", "source"]`) on an artefact. */
export function resolveDependencyPath(art: Artefact, path: string[]): Artefact {
    const resolved = tryResolveDependencyPath(art, path);
    if (!resolved) {
        throw new Error(`Consistency Check Failed: Artefact '${art.data.label || art.sortName}' is missing a dependency required by a sort equation.`);
    }
    return resolved;
}

/** Non-throwing variant used while a rule match is only partially assigned. */
function tryResolveDependencyPath(art: Artefact, path: string[]): Artefact | undefined {
    let current: Artefact | undefined = art;
    for (const segment of path) {
        current = current?.dependencies[segment];
        if (!current) return undefined;
    }
    return current;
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

export class Layer {
    public id: string;
    public name = $state<string>('');
    public parentId = $state<string | null>(null);
    public color = $state<string>('#3498db');
    public colorEnabled = $state(false);
    public visible = $state(true);

    constructor(
        id: string,
        name: string,
        parentId: string | null = null,
        color: string = "#3498db",
        colorEnabled: boolean = false,
        visible: boolean = true
    ) {
        this.id = id;
        this.name = name;
        this.parentId = parentId;
        this.color = color;
        this.colorEnabled = colorEnabled;
        this.visible = visible;
    }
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
 * Process `items` one at a time, always taking the first remaining item whose
 * dependencies are ready, until every item has been processed.
 *
 * `process` is what makes later items ready, so readiness is re-checked after each
 * step. When no remaining item is ready the order cannot be satisfied and `onStuck`
 * is called with the items that are left; it is expected not to return.
 */
export function processWhenReady<T>(
    items: readonly T[],
    isReady: (item: T) => boolean,
    process: (item: T) => void,
    onStuck: (remaining: T[]) => never
): void {
    const remaining = [...items];
    while (remaining.length > 0) {
        const idx = remaining.findIndex(isReady);
        if (idx === -1) {
            onStuck(remaining);
        }
        process(remaining.splice(idx, 1)[0]);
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

/**
 * Order artefacts by their sort's position in `SortStore.getSortNames()`, keeping
 * the given order among artefacts of the same sort.
 *
 * This is enough to satisfy the one requirement the pattern matcher has on
 * ordering: when an artefact is filled in, the artefacts it depends on are already
 * assigned, because any dependency's sort is declared before this artefact's sort.
 * Sorts cannot depend on themselves, so there is no ordering to fail here.
 */
export function orderPatternBySort(pattern: Artefact[], rank: Map<string, number>): Artefact[] {
    const rankOf = (a: Artefact): number => {
        const r = rank.get(a.sortName);
        return r === undefined ? Number.MAX_SAFE_INTEGER : r;
    };
    return pattern
        .map((artefact, i) => ({ artefact, i }))
        .sort((l, r) => rankOf(l.artefact) - rankOf(r.artefact) || l.i - r.i)
        .map(entry => entry.artefact);
}

/**
 * The legal primitive values for a sort's data attributes, matching the
 * attribute types "number", "string", "boolean" and "position".
 */
export type DataAttributeValue = string | number | boolean | [number, number];

/**
 * Precomputed reverse-dependency lookup used to inject a boolean field per
 * parent sort (a sort with exactly one dependency of the artefact's sort)
 * into resolved data. Built once per `Drawing.draw` call.
 */
export interface ReverseDependencyInfo {
    /** sortName -> names of parent sorts that have exactly one dependency of that sort */
    fieldsFor: Map<string, string[]>;
    /** artefact -> set of parent sort names that have a visible artefact depending on it */
    present: Map<Artefact, Set<string>>;
}

export class Artefact {
    public svgElement: D3Context | null = null; // Store the rendered SVG element
    public readonly id: string;
    public sortName = $state<string>('');
    public dependencies = $state.raw<Record<string, Artefact>>({});
    public data = $state<Record<string, any>>({});
    protected drawFunction: (data: any, context: D3Context) => D3Context | null;
    public layerId = $state<string>('root');
    public visible = $state(true);

    constructor(
        id: string,
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        drawFunction: (data: any, context: D3Context) => D3Context | null,
        layerId: string = "root",
        visible: boolean = true
    ) {
        this.id = id;
        this.sortName = sortName;
        this.dependencies = dependencies;
        this.data = data;
        this.drawFunction = drawFunction;
        this.layerId = layerId;
        this.visible = visible;
    }

    getResolvedData(
        isLayerVisible?: (layerId: string) => boolean,
        reverseInfo?: ReverseDependencyInfo,
        sortDef?: SortDefinition,
        getSortDef?: (sortName: string) => SortDefinition | undefined
    ): Record<string, any> {
        const result = { ...this.data };
        if (reverseInfo) {
            const parentFields = reverseInfo.fieldsFor.get(this.sortName);
            if (parentFields) {
                const presentSorts = reverseInfo.present.get(this);
                for (const field of parentFields) {
                    if (field in result || field in this.dependencies) continue;
                    result[field] = presentSorts?.has(field) ?? false;
                }
            }
        }
        for (const [key, depArtefact] of Object.entries(this.dependencies)) {
            const depSortDef = getSortDef ? getSortDef(depArtefact.sortName) : undefined;
            result[key] = depArtefact.getResolvedData(isLayerVisible, reverseInfo, depSortDef, getSortDef);
        }
        // Resolve relativePosition fields: add offset to the dependency's position
        if (sortDef) {
            for (const [attrName, attrType] of Object.entries(sortDef.attributes)) {
                const rpMeta = getRelativePositionMeta(attrType);
                if (!rpMeta) continue;
                const offset = result[attrName];
                if (!Array.isArray(offset) || offset.length !== 2) continue;
                const [depKey, fieldPath] = rpMeta.target.split(".");
                let resolved: any = result[depKey];
                for (const segment of fieldPath.split(".")) {
                    resolved = resolved?.[segment];
                }
                if (Array.isArray(resolved) && resolved.length === 2) {
                    result[attrName] = [resolved[0] + offset[0], resolved[1] + offset[1]];
                }
            }
        }
        return result;
    }

    getSelfAndDependencies(): Set<Artefact> {
        const result = new Set<Artefact>();
        result.add(this);
        for (const depArtefact of Object.values(this.dependencies)) {
            for (const nestedDep of depArtefact.getSelfAndDependencies()) {
                result.add(nestedDep);
            }
        }
        return result;
    }

    draw(context: D3Context, isLayerVisible?: (layerId: string) => boolean, reverseInfo?: ReverseDependencyInfo, sortDef?: SortDefinition, getSortDef?: (sortName: string) => SortDefinition | undefined): void {
        this.svgElement = this.drawFunction(this.getResolvedData(isLayerVisible, reverseInfo, sortDef, getSortDef), context);
    }
}

export class EqualityArtefact extends Artefact {
    public children = $state.raw<Artefact[]>([]);

    constructor(
        id: string,
        children: Artefact[],
        data: Record<string, any> = {},
        layerId: string = "root",
        visible: boolean = true
    ) {
        const deps: Record<string, Artefact> = {};
        children.forEach((child, idx) => {
            deps[`${idx}`] = child;
        });
        super(id, "Equality", deps, data, () => null, layerId, visible);
        this.children = [...children];
    }

    public setChildren(newChildren: Artefact[]): void {
        this.children = [...newChildren];
        const newDeps: Record<string, Artefact> = {};
        this.children.forEach((child, idx) => {
            newDeps[`${idx}`] = child;
        });
        this.dependencies = newDeps;
    }
}

export function checkRuleStructure(layers: Array<{ id: string; name: string; parentId: string | null }>): { isRule: boolean; reason?: string } {
    const rootLayers = layers.filter(l => l.parentId === null);

    // Rule condition 1: At most one root layer
    if (rootLayers.length > 1) {
        return {
            isRule: false,
            reason: `Drawing has ${rootLayers.length} root layers (at most 1 allowed).`
        };
    }

    // Rule condition 2: Depth at most 3
    const getLayerDepth = (layerId: string): number => {
        let depth = 0;
        let current: string | null = layerId;
        const visited = new Set<string>();
        while (current) {
            if (visited.has(current)) break;
            visited.add(current);
            depth++;
            const layer = layers.find(l => l.id === current);
            current = layer ? layer.parentId : null;
        }
        return depth;
    };

    for (const layer of layers) {
        const depth = getLayerDepth(layer.id);
        if (depth > 3) {
            return {
                isRule: false,
                reason: `Layer '${layer.name}' exceeds maximum allowed depth of 3 (current depth: ${depth}).`
            };
        }
    }

    // Rule condition 3: Exactly one child of the root layer that does not have any children
    if (rootLayers.length === 0) {
        return {
            isRule: false,
            reason: "Drawing has no root layer (a rule requires exactly one child of the root layer with no children)."
        };
    }

    const root = rootLayers[0];
    const rootChildren = layers.filter(l => l.parentId === root.id);
    const leafRootChildren = rootChildren.filter(child => {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        return childrenOfChild.length === 0;
    });

    if (leafRootChildren.length !== 1) {
        return {
            isRule: false,
            reason: `Root layer must have exactly 1 child layer without children, but found ${leafRootChildren.length}.`
        };
    }

    // Rule condition 4: Each child layer of the root layer has at most one child layer
    for (const child of rootChildren) {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        if (childrenOfChild.length > 1) {
            return {
                isRule: false,
                reason: `Child layer '${child.name}' of the root layer has ${childrenOfChild.length} child layers (at most 1 allowed).`
            };
        }
    }

    return { isRule: true };
}

export class Drawing {
    public sortStore: SortStore;
    private artefacts = $state<Artefact[]>([]);
    private layers = new SvelteMap<string, Layer>();
    private focusedLayerId = $state<string | null>(null);
    private ruleFlag = $state(false);
    private reversibleFlag = $state(false);
    private rocqProofStr = $state<string | null>(null);
    private proofTraceStr = $state<ProofTrace | null>(null);
    private nextArtefactId: number = 1;
    private nextLayerId: number = 1;

    constructor(sortStore: SortStore) {
        this.sortStore = sortStore;
        this.addLayer("root", "Root Layer", null, "#3498db", false);
    }

    public get isRule(): boolean {
        return this.ruleFlag;
    }

    public setIsRule(isRule: boolean): void {
        if (isRule) {
            const check = this.checkRuleConditions();
            if (!check.isRule) {
                throw new Error(`Consistency Check Failed: Drawing cannot be marked as a rule: ${check.reason}`);
            }
        } else {
            // Reversibility only makes sense for a rule: dropping the rule
            // marking drops it too, so the flag can never outlive it.
            this.reversibleFlag = false;
        }
        this.ruleFlag = isRule;
    }

    /**
     * Whether this second-order rule's reverse rules (see
     * `generateFirstOrderReverseRules`) may be applied implicitly, without
     * being generated and stored as their own drawings.
     */
    public get isReversible(): boolean {
        return this.reversibleFlag;
    }

    public setIsReversible(isReversible: boolean): void {
        if (isReversible) {
            if (!this.ruleFlag) {
                throw new Error("Consistency Check Failed: Drawing cannot be marked reversible: it is not marked as a rule.");
            }
            // Throws with a precise reason when the rule cannot produce a
            // reverse rule for each of its premise layers.
            generateFirstOrderReverseRules(this);
        }
        this.reversibleFlag = isReversible;
    }

    public get rocqProof(): string | null {
        return this.rocqProofStr;
    }

    public setRocqProof(proof: string | null): void {
        this.rocqProofStr = proof;
    }

    public get proofTrace(): ProofTrace | null {
        return this.proofTraceStr;
    }

    public setProofTrace(trace: ProofTrace | null): void {
        this.proofTraceStr = trace;
    }

    public checkRuleConditions(): { isRule: boolean; reason?: string } {
        return checkRuleStructure(Array.from(this.layers.values()));
    }

    public checkLayerProvable(layerId: string): { provable: boolean; reason?: string; match?: Map<Artefact, Artefact> } {
        const layer = this.layers.get(layerId);
        if (!layer) {
            throw new Error(`Consistency Check Failed: Layer '${layerId}' does not exist.`);
        }
        if (layer.parentId === null) {
            return { provable: false, reason: `Layer '${layer.name}' has no parent layer.` };
        }

        const parentId: string = layer.parentId;
        const parentLayer = this.layers.get(parentId);
        const parentName = parentLayer ? parentLayer.name : parentId;

        const layerArtefacts = this.artefacts.filter(a => a.layerId === layerId);
        const parentArtefacts = this.artefacts.filter(b => b.layerId === parentId);

        const pattern: Artefact[] = [];
        const equalityConstraints: Array<{ children: Artefact[] }> = [];

        for (const art of layerArtefacts) {
            if (art.sortName === "Equality") {
                const children = artefactChildren(art);

                if (children.length < 2) {
                    return {
                        provable: false,
                        reason: `Degenerate equality artefact (fewer than 2 children) in layer '${layer.name}'.`
                    };
                }

                equalityConstraints.push({ children });
            } else {
                pattern.push(art);
            }
        }

        const patternSet = new Set<Artefact>(pattern);
        const sortRank = sortRankMap(this.sortStore);
        const assignment = new Map<Artefact, Artefact>();

        // Every equality check below happens at the same layer. Build the
        // adjacency graph once instead of rebuilding it inside areEqual() for
        // every candidate and every dependency.
        const equalityAdjacency = buildEqualityAdjacency(this, parentId);
        const areEqual = (a: Artefact, b: Artefact): boolean => isEqualityConnected(equalityAdjacency, a, b);
        const matchesExpected = (candidate: Artefact, expected: Artefact): boolean =>
            candidate === expected || areEqual(candidate, expected);

        const candidatesBySort = new Map<string, Artefact[]>();
        for (const cand of parentArtefacts) {
            let list = candidatesBySort.get(cand.sortName);
            if (!list) {
                list = [];
                candidatesBySort.set(cand.sortName, list);
            }
            list.push(cand);
        }
        const candidatesOf = (a: Artefact): Artefact[] => candidatesBySort.get(a.sortName) ?? [];

        interface EquationEndpoint { pattern: Artefact; path: string[] }
        interface EquationCheck { endpoints: EquationEndpoint[] | null }
        const equationChecks = new Map<Artefact, EquationCheck[]>();
        for (const a of pattern) {
            const def = this.sortStore.getSort(a.sortName);
            if (!def || def.equations.length === 0) continue;

            const checks: EquationCheck[] = def.equations.map(equation => {
                const endpoints: EquationEndpoint[] = [];
                for (const path of equation.paths) {
                    const endpoint = tryResolveDependencyPath(a, path);
                    if (!endpoint) return { endpoints: null };
                    endpoints.push({ pattern: endpoint, path });
                }
                return { endpoints };
            });
            equationChecks.set(a, checks);
        }

        const checkSortEquations = (
            a: Artefact,
            cand: Artefact,
            images: Map<Artefact, Artefact>,
            partial: boolean
        ): boolean => {
            for (const check of equationChecks.get(a) ?? []) {
                if (!check.endpoints) return false;
                const hosts = check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));
                if (hosts.some(host => host === undefined)) return false;

                const values = check.endpoints.map(endpoint =>
                    patternSet.has(endpoint.pattern) ? images.get(endpoint.pattern) : endpoint.pattern
                );
                // A pattern endpoint may be assigned after the artefact whose
                // equation mentions it; its image is checked when that endpoint
                // is assigned and again at the leaf.
                if (values.some(value => value === undefined)) {
                    if (!partial) return false;
                    continue;
                }

                const firstHost = hosts[0]!;
                const firstValue = values[0]!;
                if (!areEqual(firstHost, firstValue)) return false;
                for (let i = 1; i < hosts.length; i++) {
                    if (!areEqual(firstHost, hosts[i]!) || !areEqual(firstValue, values[i]!)) {
                        return false;
                    }
                }
            }
            return true;
        };

        // When a dependent artefact is assigned before one of the artefacts it
        // refers to, remember where that reference's image must land.
        interface ForwardConstraint { expected: Artefact }
        const constraints = new Map<Artefact, ForwardConstraint[]>();

        const candidateIsAllowed = (a: Artefact, cand: Artefact): boolean => {
            for (const constraint of constraints.get(a) ?? []) {
                if (!matchesExpected(cand, constraint.expected)) return false;
            }
            for (const [key, dep] of Object.entries(a.dependencies)) {
                const hostDep = cand.dependencies[key];
                if (hostDep === undefined) return false;
                if (patternSet.has(dep)) {
                    const image = assignment.get(dep);
                    if (image !== undefined && !matchesExpected(hostDep, image)) return false;
                } else if (!matchesExpected(hostDep, dep)) {
                    return false;
                }
            }
            return checkSortEquations(a, cand, assignment, true);
        };

        const feasibleChoices = (a: Artefact): Artefact[] => {
            const choices: Artefact[] = [];
            for (const cand of candidatesOf(a)) {
                if (candidateIsAllowed(a, cand)) choices.push(cand);
            }
            return choices;
        };

        const checkEqualityConstraints = (): boolean => {
            for (const c of equalityConstraints) {
                const imgs: Artefact[] = [];
                for (const child of c.children) {
                    const img = patternSet.has(child) ? assignment.get(child) : child;
                    if (!img) return false;
                    imgs.push(img);
                }
                for (let i = 1; i < imgs.length; i++) {
                    if (!areEqual(imgs[0], imgs[i])) return false;
                }
            }
            for (const [a, cand] of assignment) {
                if (!checkSortEquations(a, cand, assignment, false)) return false;
            }
            return true;
        };

        const backtrack = (): boolean => {
            // Most-constrained-first: assigning scarce, highly constraining
            // artefacts early prunes whole branches at once.
            let next: Artefact | null = null;
            let nextChoices: Artefact[] = [];
            let bestSize = Infinity;
            let bestScore = -Infinity;
            for (const a of pattern) {
                if (assignment.has(a)) continue;
                const choices = feasibleChoices(a);
                if (choices.length === 0) return false;
                let depCount = 0;
                for (const dep of Object.values(a.dependencies)) {
                    if (patternSet.has(dep)) depCount++;
                }
                const score = depCount * 100000 + (sortRank.get(a.sortName) ?? -1);
                if (choices.length < bestSize || (choices.length === bestSize && score > bestScore)) {
                    bestSize = choices.length;
                    bestScore = score;
                    next = a;
                    nextChoices = choices;
                }
            }

            if (!next) return checkEqualityConstraints();

            const a = next;
            for (const cand of nextChoices) {
                const added: Array<{ dep: Artefact; constraint: ForwardConstraint }> = [];
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (!patternSet.has(dep) || assignment.has(dep)) continue;
                    const hostDep = cand.dependencies[key];
                    if (!hostDep) continue;
                    const constraint: ForwardConstraint = { expected: hostDep };
                    const list = constraints.get(dep) ?? [];
                    list.push(constraint);
                    constraints.set(dep, list);
                    added.push({ dep, constraint });
                }
                for (const check of equationChecks.get(a) ?? []) {
                    if (!check.endpoints) continue;
                    const hosts = check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));
                    check.endpoints.forEach((endpoint, index) => {
                        if (!patternSet.has(endpoint.pattern) || assignment.has(endpoint.pattern)) return;
                        const host = hosts[index];
                        if (!host) return;
                        const constraint: ForwardConstraint = { expected: host };
                        const list = constraints.get(endpoint.pattern) ?? [];
                        list.push(constraint);
                        constraints.set(endpoint.pattern, list);
                        added.push({ dep: endpoint.pattern, constraint });
                    });
                }

                assignment.set(a, cand);
                if (backtrack()) return true;
                assignment.delete(a);
                for (const { dep, constraint } of added) {
                    const list = constraints.get(dep)!;
                    const index = list.indexOf(constraint);
                    if (index >= 0) list.splice(index, 1);
                }
            }
            return false;
        };

        if (backtrack()) {
            return { provable: true, match: new Map(assignment) };
        }

        return {
            provable: false,
            reason: `Layer '${layer.name}' has no match in parent layer '${parentName}' compatible with its dependencies up to provable equality.`
        };
    }

    public addLayer(
        id: string,
        name: string,
        parentId: string | null = null,
        color: string = "#3498db",
        colorEnabled: boolean = false,
        visible: boolean = true
    ): Layer {
        if (this.layers.has(id)) {
            throw new Error(`Layer with id '${id}' already exists.`);
        }
        if (parentId !== null && !this.layers.has(parentId)) {
            throw new Error(`Parent layer '${parentId}' does not exist.`);
        }
        const layer = new Layer(id, name, parentId, color, colorEnabled, visible);
        this.layers.set(id, layer);
        return layer;
    }

    public isLayerVisible(layerId: string): boolean {
        let current: string | null = layerId;
        while (current && this.layers.has(current)) {
            const layer: Layer = this.layers.get(current)!;
            if (!layer.visible) {
                return false;
            }
            current = layer.parentId;
        }
        return true;
    }

    public getLayer(id: string): Layer | undefined {
        return this.layers.get(id);
    }

    public getAllLayers(): Layer[] {
        return Array.from(this.layers.values());
    }

    public getFocusedLayerId(): string | null {
        return this.focusedLayerId;
    }

    public setFocusedLayer(id: string | null): void {
        if (id !== null && !this.layers.has(id)) {
            throw new Error(`Layer '${id}' does not exist.`);
        }
        this.focusedLayerId = id;
    }

    public getAncestors(layerId: string): Set<string> {
        const ancestors = new Set<string>();
        let current: string | null = layerId;
        while (current && this.layers.has(current)) {
            ancestors.add(current);
            const layer: Layer = this.layers.get(current)!;
            current = layer.parentId;
        }
        return ancestors;
    }

    public getLayerDepth(layerId: string): number {
        let depth = 0;
        let current: string | null = layerId;
        const visited = new Set<string>();
        while (current && this.layers.has(current) && !visited.has(current)) {
            visited.add(current);
            depth++;
            const layer: Layer = this.layers.get(current)!;
            current = layer.parentId;
        }
        return depth;
    }

    public getBestLayerForDependencies(depLayerIds: string[]): string | null {
        if (depLayerIds.length === 0) return null;
        let bestId = depLayerIds[0];
        let bestDepth = this.getLayerDepth(bestId);
        for (let i = 1; i < depLayerIds.length; i++) {
            const depth = this.getLayerDepth(depLayerIds[i]);
            if (depth > bestDepth) {
                bestDepth = depth;
                bestId = depLayerIds[i];
            }
        }
        const allowed = this.getAncestors(bestId);
        for (const id of depLayerIds) {
            if (!allowed.has(id)) return null;
        }
        return bestId;
    }

    public getDescendants(layerId: string): Set<string> {
        const descendants = new Set<string>();
        descendants.add(layerId);

        let addedNew = true;
        while (addedNew) {
            addedNew = false;
            for (const layer of this.layers.values()) {
                if (layer.parentId && descendants.has(layer.parentId) && !descendants.has(layer.id)) {
                    descendants.add(layer.id);
                    addedNew = true;
                }
            }
        }
        return descendants;
    }

    public removeLayer(layerId: string): void {
        if (!this.layers.has(layerId)) return;

        const descendants = this.getDescendants(layerId);

        // Remove all artefacts in any of these layers
        this.artefacts = this.artefacts.filter(art => !descendants.has(art.layerId));

        // Remove the layers
        for (const id of descendants) {
            this.layers.delete(id);
        }

        if (this.focusedLayerId && descendants.has(this.focusedLayerId)) {
            this.focusedLayerId = null;
        }

        // If all layers were deleted, re-create default root layer
        if (this.layers.size === 0) {
            this.addLayer("root", "Root Layer", null, "#3498db", false);
        }
    }

    // Deep-copy a layer together with all of its descendants (see
    // getDescendants) as a sibling of the original: the new subtree mirrors the
    // shape, colours and visibility of the source and has the same ancestor
    // chain, so every copied artefact still satisfies the layer rules that its
    // original satisfied.
    //
    // Artefacts are copied structurally rather than as "provably equal"
    // duplicates: dependencies that stay inside the subtree are remapped to the
    // copies, dependencies reaching outside keep pointing at the originals.
    // Nothing outside the subtree can depend on a subtree artefact, because a
    // dependency may only target the artefact's own layer or an ancestor, so the
    // subtree is already the full reverse-dependency closure.
    public duplicateLayerSubtree(layerId: string, name?: string): Layer {
        const original = this.layers.get(layerId);
        if (!original) {
            throw new Error(`Consistency Check Failed: Layer '${layerId}' does not exist.`);
        }

        const subtree = this.getDescendants(layerId);
        const idMap = new Map<string, string>();
        let newRoot: Layer | null = null;

        for (const layer of this.getLayersTopological()) {
            if (!subtree.has(layer.id)) continue;
            const isCopyRoot = layer.id === layerId;
            const newId = this.mintLayerId();
            idMap.set(layer.id, newId);
            const copy = this.addLayer(
                newId,
                isCopyRoot ? (name ?? `${original.name} (copy)`) : `${layer.name} (copy)`,
                // Descendant parents are always in the subtree and already
                // mapped (topological order); the copy root keeps the original's.
                layer.parentId === null ? null : (idMap.get(layer.parentId) ?? layer.parentId),
                layer.color,
                layer.colorEnabled,
                layer.visible
            );
            if (isCopyRoot) newRoot = copy;
        }

        // Copy artefacts parents-first so that a copy's remapped dependencies
        // are themselves copies by the time they are needed.
        const copies = new Map<Artefact, Artefact>();
        let pending = this.artefacts.filter(art => subtree.has(art.layerId));
        while (pending.length > 0) {
            const nextIndex = pending.findIndex(art =>
                Object.values(art.dependencies)
                    .every(dep => !subtree.has(dep.layerId) || copies.has(dep))
            );
            if (nextIndex === -1) {
                throw new Error(`Consistency Check Failed: Cyclic dependencies among the artefacts of layer '${original.name}'.`);
            }
            const [art] = pending.splice(nextIndex, 1);

            const dependencies: Record<string, Artefact> = {};
            for (const [depKey, dep] of Object.entries(art.dependencies)) {
                dependencies[depKey] = copies.get(dep) ?? dep;
            }
            const data = JSON.parse(JSON.stringify(art.data));
            const targetLayerId = idMap.get(art.layerId)!;

            copies.set(
                art,
                (art.sortName === "Equality" || art instanceof EqualityArtefact)
                    ? this.newEqualityArtefact(Object.values(dependencies), targetLayerId, data)
                    : this.newArtefact(art.sortName, dependencies, data, targetLayerId)
            );
        }

        return newRoot!;
    }

    // Move `artefact` to `targetLayerId`, relocating any artefacts whose layer
    // would otherwise violate the layer hierarchy. Dependencies that would no
    // longer be at or above the target layer, and dependents that would no
    // longer be at or below it, are moved to the target layer as well. The
    // relocation is iterated to a fixed point so transitive conflicts are
    // resolved too.
    //
    // Returns the additional artefacts whose layer changed (excluding
    // `artefact` itself, and excluding equalities merged away), in drawing
    // order. A move that is already consistent returns an empty list.
    public setArtefactLayer(artefact: Artefact, targetLayerId: string): Artefact[] {
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Layer '${targetLayerId}' does not exist.`);
        }
        if (artefact.layerId === targetLayerId) {
            return [];
        }

        const moved = this.collectLayerRelocation(artefact, targetLayerId);

        // Apply the relocation provisionally so equality validation sees the
        // final layer assignment. Roll back if an equality cannot live there.
        const previousLayers = new Map<Artefact, string>();
        for (const art of moved) {
            previousLayers.set(art, art.layerId);
            art.layerId = targetLayerId;
        }

        try {
            for (const art of moved) {
                if (art.sortName === "Equality") {
                    this.validateEqualityDependencies(artefactChildren(art), targetLayerId);
                }
            }
            this.validateDrawingEquations();
        } catch (err) {
            for (const [art, layerId] of previousLayers) {
                art.layerId = layerId;
            }
            throw err;
        }

        // Merge equalities that now share children on the target layer, keeping
        // the moved ones alive where possible.
        const movedEqualities = new Set(moved.filter(art => art.sortName === "Equality"));
        this.consolidateEqualities(targetLayerId, movedEqualities);

        return moved.filter(art =>
            art !== artefact && this.artefacts.includes(art)
        );
    }

    // The set of artefacts that must join `artefact` on `targetLayerId` so that
    // every dependency sits in the target layer or one of its ancestors, and
    // every dependent sits in the target layer or one of its descendants.
    private collectLayerRelocation(artefact: Artefact, targetLayerId: string): Artefact[] {
        const allowedAncestors = this.getAncestors(targetLayerId);
        const allowedDescendants = this.getDescendants(targetLayerId);

        const dependents = new Map<Artefact, Artefact[]>();
        for (const art of this.artefacts) {
            for (const dep of Object.values(art.dependencies)) {
                const list = dependents.get(dep);
                if (list) {
                    list.push(art);
                } else {
                    dependents.set(dep, [art]);
                }
            }
        }

        const moving = new Set<Artefact>([artefact]);
        const queue = [artefact];
        while (queue.length > 0) {
            const current = queue.shift()!;

            for (const dep of Object.values(current.dependencies)) {
                if (!allowedAncestors.has(dep.layerId) && !moving.has(dep)) {
                    moving.add(dep);
                    queue.push(dep);
                }
            }

            for (const dependent of dependents.get(current) ?? []) {
                if (!allowedDescendants.has(dependent.layerId) && !moving.has(dependent)) {
                    moving.add(dependent);
                    queue.push(dependent);
                }
            }
        }

        return this.artefacts.filter(art => moving.has(art));
    }

    public getLayersTopological(): Layer[] {
        const result: Layer[] = [];
        const visited = new Set<string>();

        const visit = (layerId: string) => {
            if (visited.has(layerId)) return;
            const layer = this.layers.get(layerId);
            if (!layer) return;
            if (layer.parentId && this.layers.has(layer.parentId) && !visited.has(layer.parentId)) {
                visit(layer.parentId);
            }
            visited.add(layerId);
            result.push(layer);
        };

        for (const layerId of this.layers.keys()) {
            visit(layerId);
        }
        return result;
    }

    public areEqual(a: Artefact, b: Artefact, layerId: string): boolean {
        if (a === b) return true;
        return isEqualityConnected(buildEqualityAdjacency(this, layerId), a, b);
    }

    /**
     * Check an artefact's sort equations against the given artefact list.
     * All paths in one equation denote artefacts that must be provably equal.
     */
    public validateSortEquations(
        art: Artefact,
        artefacts: readonly Artefact[] = this.artefacts,
        layerId: string = art.layerId
    ): void {
        const def = this.sortStore.getSort(art.sortName);
        if (!def || def.equations.length === 0) return;
        const adj = buildEqualityAdjacencyFor(artefacts, this.getAncestors(layerId));
        for (const eq of def.equations) {
            const endpoints = eq.paths.map(path => resolveDependencyPath(art, path));
            const first = endpoints[0];
            for (let i = 1; i < endpoints.length; i++) {
                if (!isEqualityConnected(adj, first, endpoints[i])) {
                    throw new Error(
                        `Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (sort '${art.sortName}') violates equation '${eq.raw}': ` +
                        `'${first.data.label || first.sortName}' and '${endpoints[i].data.label || endpoints[i].sortName}' are not provably equal.`
                    );
                }
            }
        }
    }

    /** Check every artefact in a drawing against its sort equations. */
    public validateDrawingEquations(artefacts: readonly Artefact[] = this.artefacts): void {
        const adjByLayer = new Map<string, Map<Artefact, Set<Artefact>>>();
        for (const art of artefacts) {
            const def = this.sortStore.getSort(art.sortName);
            if (!def || def.equations.length === 0) continue;
            let adj = adjByLayer.get(art.layerId);
            if (!adj) {
                adj = buildEqualityAdjacencyFor(artefacts, this.getAncestors(art.layerId));
                adjByLayer.set(art.layerId, adj);
            }
            for (const eq of def.equations) {
                const endpoints = eq.paths.map(path => resolveDependencyPath(art, path));
                const first = endpoints[0];
                for (let i = 1; i < endpoints.length; i++) {
                    if (!isEqualityConnected(adj, first, endpoints[i])) {
                        throw new Error(
                            `Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (sort '${art.sortName}') violates equation '${eq.raw}': ` +
                            `'${first.data.label || first.sortName}' and '${endpoints[i].data.label || endpoints[i].sortName}' are not provably equal.`
                        );
                    }
                }
            }
        }
    }

    /**
     * Run a mutation that may invalidate sort equations. On failure the drawing
     * is restored so a rejected edit never leaves it in an inconsistent state.
     */
    private validatedMutation<T>(mutate: () => T): T {
        const savedArtefacts = this.artefacts;
        const savedDependencies = savedArtefacts.map(art => [art, art.dependencies] as const);
        const savedData = savedArtefacts.map(art => [art, { ...art.data }] as const);
        const savedChildren = savedArtefacts
            .filter((art): art is EqualityArtefact => art instanceof EqualityArtefact)
            .map(art => [art, art.children] as const);
        try {
            const result = mutate();
            this.validateDrawingEquations();
            return result;
        } catch (error) {
            this.artefacts = savedArtefacts;
            for (const [art, deps] of savedDependencies) art.dependencies = deps;
            for (const [art, data] of savedData) art.data = data;
            for (const [art, children] of savedChildren) art.setChildren(children);
            throw error;
        }
    }

    public validateEqualityDependencies(artefacts: Artefact[], layerId: string): void {
        const uniqueArtefacts = Array.from(new Set(artefacts));
        if (uniqueArtefacts.length < 2) {
            throw new Error("Consistency Check Failed: An equality artefact must connect at least two distinct artefacts.");
        }

        const allowedAncestors = this.getAncestors(layerId);

        // 1. Validate sort uniformity & layer hierarchy
        const firstSort = uniqueArtefacts[0].sortName;
        for (const art of uniqueArtefacts) {
            if (art.sortName !== firstSort) {
                throw new Error(`Consistency Check Failed: All artefacts in an equality artefact must be of the same sort. Found '${firstSort}' and '${art.sortName}'.`);
            }
            if (!allowedAncestors.has(art.layerId)) {
                const artLayerName = this.layers.get(art.layerId)?.name || art.layerId;
                const targetLayerName = this.layers.get(layerId)?.name || layerId;
                throw new Error(`Consistency Check Failed: Artefact '${art.data.label || art.sortName}' (in layer '${artLayerName}') is not in layer '${targetLayerName}' or any of its lower ancestor layers.`);
            }
        }

        // 2. Pairwise dependency check against first artefact
        const sortDef = this.sortStore.getSort(firstSort);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${firstSort}' is not defined.`);
        }

        const firstArt = uniqueArtefacts[0];
        for (let i = 1; i < uniqueArtefacts.length; i++) {
            const otherArt = uniqueArtefacts[i];

            for (const [depKey] of Object.entries(sortDef.dependencies)) {
                const firstDep = firstArt.dependencies[depKey];
                const otherDep = otherArt.dependencies[depKey];

                if (!firstDep || !otherDep) {
                    throw new Error(`Consistency Check Failed: Missing artefact dependency '${depKey}' for equality check.`);
                }
                if (!this.areEqual(firstDep, otherDep, layerId)) {
                    throw new Error(`Consistency Check Failed: Dependencies '${depKey}' of artefacts '${firstArt.data.label || firstArt.sortName}' and '${otherArt.data.label || otherArt.sortName}' are not equal at layer '${layerId}'.`);
                }
            }
        }
    }

    public addEqualityArtefactUnchecked(
        children: Artefact[],
        layerId: string,
        data: Record<string, any> = {},
        visible: boolean = true
    ): EqualityArtefact {
        const eq = new EqualityArtefact(this.mintId(), children, data, layerId, visible);
        this.artefacts.push(eq);
        this.consolidateEqualities(layerId, new Set([eq]));
        return eq;
    }

    public newEqualityArtefact(
        artefacts: Artefact[],
        layerId?: string,
        data: Record<string, any> = {},
        visible: boolean = true
    ): EqualityArtefact {
        const targetLayerId = layerId || (this.layers.size > 0 ? Array.from(this.layers.keys())[0] : "root");
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
        }

        const inputSet = new Set(artefacts);
        if (inputSet.size < 2) {
            throw new Error("Consistency Check Failed: An equality artefact must connect at least two distinct artefacts.");
        }

        // Search for overlapping equality artefacts on the exact SAME layer
        const sameLayerEqualities = this.artefacts.filter(
            art => (art instanceof EqualityArtefact || art.sortName === "Equality") && art.layerId === targetLayerId
        );

        const overlapping: Artefact[] = [];
        for (const eq of sameLayerEqualities) {
            const children = artefactChildren(eq);
            if (children.some(c => inputSet.has(c))) {
                overlapping.push(eq);
            }
        }

        if (overlapping.length > 0) {
            const combinedChildrenSet = new Set<Artefact>(inputSet);
            for (const eq of overlapping) {
                const children = artefactChildren(eq);
                children.forEach(c => combinedChildrenSet.add(c));
            }

            const combinedChildren = Array.from(combinedChildrenSet);
            this.validateEqualityDependencies(combinedChildren, targetLayerId);

            const mainEq = overlapping[0];
            let resultEq: EqualityArtefact;
            if (mainEq instanceof EqualityArtefact) {
                mainEq.setChildren(combinedChildren);
                Object.assign(mainEq.data, data);
                if (visible !== undefined) mainEq.visible = visible;
                resultEq = mainEq;
            } else {
                const idx = this.artefacts.indexOf(mainEq);
                resultEq = new EqualityArtefact(this.mintId(), combinedChildren, { ...mainEq.data, ...data }, targetLayerId, visible);
                if (idx !== -1) this.artefacts[idx] = resultEq;
            }

            for (let i = 1; i < overlapping.length; i++) {
                const toRemove = overlapping[i];
                this.artefacts = this.artefacts.filter(a => a !== toRemove);
            }

            this.consolidateEqualities(targetLayerId, new Set([resultEq]));
            return resultEq;
        } else {
            const initialChildren = Array.from(inputSet);
            this.validateEqualityDependencies(initialChildren, targetLayerId);

            const newEq = new EqualityArtefact(this.mintId(), initialChildren, data, targetLayerId, visible);
            this.artefacts.push(newEq);
            this.consolidateEqualities(targetLayerId, new Set([newEq]));
            return newEq;
        }
    }

    newArtefact(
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
            return this.newEqualityArtefact(children, layerId, data);
        }

        const sortDef = this.sortStore.getSort(sortName);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${sortName}' is not defined.`);
        }

        // A slider left out of `data` falls back to its declared default.
        const resolvedData = withSliderDefaults(sortDef, data);

        const targetLayerId = layerId || (this.layers.size > 0 ? Array.from(this.layers.keys())[0] : "root");
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
        }

        const allowedAncestors = this.getAncestors(targetLayerId);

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
            if (!allowedAncestors.has(providedValue.layerId)) {
                const depLayerName = this.layers.get(providedValue.layerId)?.name || providedValue.layerId;
                const targetLayerName = this.layers.get(targetLayerId)?.name || targetLayerId;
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

        const artefact = new Artefact(this.mintId(), sortName, { ...dependencies }, resolvedData, sortDef.drawFunction, targetLayerId);
        if (validateEquations) {
            this.validateSortEquations(artefact);
        }
        this.artefacts.push(artefact);
        
        return artefact;
    }

    /**
     * Direct dependants: artefacts that reference `art` in any dependency slot.
     * Returns the dependant and the dep keys through which it references `art`.
     * Equality artefacts are included in the scan (they may reference artefacts),
     * but callers can filter them out; they cannot be duplicated.
     */
    public getDirectDependants(art: Artefact): { artefact: Artefact; depKeys: string[] }[] {
        const result: { artefact: Artefact; depKeys: string[] }[] = [];
        for (const other of this.artefacts) {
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
    public getTransitiveDependants(roots: Artefact[]): Artefact[] {
        const rootSet = new Set(roots);
        const seen = new Set<Artefact>();
        const queue = [...roots];
        while (queue.length > 0) {
            const current = queue.shift()!;
            for (const { artefact } of this.getDirectDependants(current)) {
                if (rootSet.has(artefact) || seen.has(artefact)) continue;
                seen.add(artefact);
                queue.push(artefact);
            }
        }
        return this.artefacts.filter(a => seen.has(a));
    }

    public duplicateArtefact(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string
    ): { artefact: Artefact; equality: EqualityArtefact } {
        const result = this.duplicateArtefacts(original, dependencies, data, layerId, []);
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
    public duplicateArtefacts(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string,
        alsoDuplicate: Artefact[] = []
    ): { created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> } {
        return this.validatedMutation(() => this._duplicateArtefactsImpl(original, dependencies, data, layerId, alsoDuplicate));
    }

    private _duplicateArtefactsImpl(
        original: Artefact,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId?: string,
        alsoDuplicate: Artefact[] = []
    ): { created: Array<{ original: Artefact; artefact: Artefact; equality: EqualityArtefact }> } {
        if (!this.artefacts.includes(original)) {
            throw new Error("Consistency Check Failed: Cannot duplicate an artefact that does not exist in the drawing.");
        }
        if (original.sortName === "Equality" || original instanceof EqualityArtefact) {
            throw new Error("Consistency Check Failed: Cannot duplicate an equality artefact.");
        }

        const targetLayerId = layerId || original.layerId;
        if (!this.layers.has(targetLayerId)) {
            throw new Error(`Consistency Check Failed: Layer '${targetLayerId}' does not exist.`);
        }

        const sortDef = this.sortStore.getSort(original.sortName);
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
            if (!this.areEqual(origDep, newDep, targetLayerId)) {
                throw new Error(`Consistency Check Failed: Dependency '${depKey}' for duplicate of '${original.data.label || original.sortName}' must be provably equal to the original's dependency '${origDep.data.label || origDep.sortName}'.`);
            }
        }

        // Validate/normalize the also-duplicate set.
        const uniqueAlso: Artefact[] = [];
        const seen = new Set<Artefact>();
        for (const art of alsoDuplicate) {
            if (art === original) continue;
            if (seen.has(art)) continue;
            if (!this.artefacts.includes(art)) {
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
        const allowed = new Set<Artefact>(this.getTransitiveDependants([original]));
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

        const primary = this.newArtefact(original.sortName, dependencies, JSON.parse(JSON.stringify(data)), targetLayerId);
        primary.visible = original.visible;
        const primaryEquality = this.newEqualityArtefact([original, primary], targetLayerId);
        copies.set(original, primary);
        created.push({ original, artefact: primary, equality: primaryEquality });

        for (const art of ordered) {
            const remappedDeps: Record<string, Artefact> = {};
            for (const [depKey, dep] of Object.entries(art.dependencies)) {
                remappedDeps[depKey] = copies.get(dep) ?? dep;
            }
            const copy = this.newArtefact(art.sortName, remappedDeps, JSON.parse(JSON.stringify(art.data)), art.layerId);
            copy.visible = art.visible;
            const equality = this.newEqualityArtefact([art, copy], art.layerId);
            copies.set(art, copy);
            created.push({ original: art, artefact: copy, equality });
        }

        return { created };
    }

    draw(context: D3Context): void {
        // 1. Initialize context for all defined sorts (e.g., for SVG defs/markers)
        for (const sortDef of this.sortStore.getAllSorts()) {
            if (sortDef.initContext) {
                sortDef.initContext(context);
            }
        }

        // 2. Build reverse-dependency info: one boolean field per parent sort
        const reverseInfo = this.buildReverseDependencyInfo();

        // 3. Draw layers in topological order
        const orderedLayers = this.getLayersTopological();
        for (const layer of orderedLayers) {
            const layerGroup = context.append("g")
                .attr("class", "layer-group")
                .attr("data-layer-id", layer.id);

            if (!this.isLayerVisible(layer.id)) {
                layerGroup.attr("display", "none");
            }

            // Draw artefacts belonging to this layer
            const layerArtefacts = this.artefacts.filter(a => a.layerId === layer.id);
            const isLayerVisible = (layerId: string) => this.isLayerVisible(layerId);
            for (const artefact of layerArtefacts) {
                if (!artefact.visible) continue;
                const sortDef = this.sortStore.getSort(artefact.sortName);
                artefact.draw(layerGroup, isLayerVisible, reverseInfo, sortDef, (n) => this.sortStore.getSort(n));
                if (this.focusedLayerId !== null) {
                    const focused = this.isFocused(artefact);
                    if (artefact.svgElement && artefact.svgElement.attr) {
                        artefact.svgElement.attr("opacity", focused ? 1.0 : 0.5);
                    }
                }
            }

            // Apply partial layer color if colorEnabled
            if (layer.colorEnabled && layer.color) {
                layerGroup.classed("layer-colored", true);
                layerGroup.selectAll("line, path").attr("stroke", layer.color);
                layerGroup.selectAll("circle").attr("stroke", layer.color).attr("fill", layer.color);
            }
        }
    }

    /**
     * Computes, once per draw, the reverse-dependency lookup used to inject a
     * boolean field per parent sort (a sort with exactly one dependency of the
     * artefact's sort) into the resolved data of every artefact.
     */
    public buildReverseDependencyInfo(): ReverseDependencyInfo {
        const fieldsFor = new Map<string, string[]>();
        const singleDepSort = new Map<string, string>();

        for (const sortDef of this.sortStore.getAllSorts()) {
            const depEntries = Object.entries(sortDef.dependencies);
            if (depEntries.length !== 1) continue;
            const depSortName = depEntries[0][1];
            if (!this.sortStore.getSort(depSortName)) continue;

            singleDepSort.set(sortDef.name, depSortName);
            let list = fieldsFor.get(depSortName);
            if (!list) {
                list = [];
                fieldsFor.set(depSortName, list);
            }
            list.push(sortDef.name);
        }

        const present = new Map<Artefact, Set<string>>();
        for (const art of this.artefacts) {
            if (!this.isLayerVisible(art.layerId)) continue;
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
            set.add(art.sortName);
        }

        return { fieldsFor, present };
    }

    getArtefacts(): Artefact[] {
        return this.artefacts;
    }

    private mintId(): string {
        return `a${this.nextArtefactId++}`;
    }

    private mintLayerId(): string {
        let candidate = `layer-${this.nextLayerId++}`;
        while (this.layers.has(candidate)) {
            candidate = `layer-${this.nextLayerId++}`;
        }
        return candidate;
    }

    // Restore a persisted artefact carrying its own stable id (e.g. legacy
    // `art_N` or freshly-minted `aN`), advancing the minting counter past
    // adopted ids and rejecting duplicates.
    public adoptArtefact(
        id: string,
        sortName: string,
        dependencies: Record<string, Artefact>,
        data: Record<string, any>,
        layerId: string,
        visible: boolean = true
    ): Artefact {
        if (this.getArtefactById(id)) {
            throw new Error(`Consistency Check Failed: Duplicate artefact id '${id}' while loading drawing.`);
        }
        const match = /^a(\d+)$/.exec(id);
        if (match) {
            this.nextArtefactId = Math.max(this.nextArtefactId, parseInt(match[1], 10) + 1);
        }
        let art: Artefact;
        if (sortName === "Equality") {
            art = new EqualityArtefact(id, Object.values(dependencies), data, layerId, visible);
        } else {
            const sortDef = this.sortStore.getSort(sortName);
            if (!sortDef) {
                throw new Error(`Consistency Check Failed: Sort '${sortName}' is not defined.`);
            }
            // A slider absent from a persisted artefact (e.g. saved before the
            // sort declared it) falls back to its default rather than loading undefined.
            art = new Artefact(id, sortName, { ...dependencies }, withSliderDefaults(sortDef, data), sortDef.drawFunction, layerId, visible);
        }
        this.artefacts.push(art);
        return art;
    }

    getArtefactById(id: string): Artefact | undefined {
        return this.artefacts.find(art => art.id === id);
    }

    moveArtefact(artefact: Artefact, delta: -1 | 1): void {
        const idx = this.artefacts.indexOf(artefact);
        if (idx === -1) {
            throw new Error("Consistency Check Failed: Artefact does not belong to drawing.");
        }
        let neighbourIdx = idx + delta;
        while (neighbourIdx >= 0 && neighbourIdx < this.artefacts.length) {
            const neighbour = this.artefacts[neighbourIdx];
            if (neighbour.sortName === artefact.sortName && neighbour.layerId === artefact.layerId) {
                if (Math.abs(neighbourIdx - idx) === 1) {
                    this.artefacts[idx] = neighbour;
                    this.artefacts[neighbourIdx] = artefact;
                } else {
                    this.artefacts.splice(idx, 1);
                    if (delta === -1) {
                        this.artefacts.splice(neighbourIdx + 1, 0, artefact);
                    } else {
                        this.artefacts.splice(neighbourIdx - 1, 0, artefact);
                    }
                }
                return;
            }
            neighbourIdx += delta;
        }
    }

    removeArtefact(target: Artefact): void {
        this.validatedMutation(() => {
            this.artefacts = this.artefacts.filter(art => !art.getSelfAndDependencies().has(target));
            // Remove any equality artefacts whose children count fell below 2
            this.artefacts = this.artefacts.filter(art => {
                if (art.sortName === "Equality") {
                    const children = artefactChildren(art);
                    return children.length >= 2;
                }
                return true;
            });
        });
    }

    removeEqualityChild(eq: Artefact, childToRemove: Artefact): void {
        if (eq.sortName !== "Equality") return;

        this.validatedMutation(() => {
            const currentChildren = artefactChildren(eq);
            const remaining = currentChildren.filter(c => c !== childToRemove);
            if (remaining.length < 2) {
                this.artefacts = this.artefacts.filter(art => art !== eq);
            } else {
                this.applyEqualityChildren(eq, remaining);
            }
            this.consolidateEqualities(eq.layerId);
        });
    }

    // Set the equalized children of an equality artefact, mirroring them into
    // its numeric-string dependency keys (matching EqualityArtefact semantics).
    private applyEqualityChildren(eq: Artefact, children: Artefact[]): void {
        if (eq instanceof EqualityArtefact) {
            eq.setChildren(children);
        } else {
            const newDeps: Record<string, Artefact> = {};
            children.forEach((child, idx) => {
                newDeps[`${idx}`] = child;
            });
            eq.dependencies = newDeps;
        }
    }

    // Merge any equality artefacts that share at least one child, restricted to
    // equalities living on the same layer. Each connected component collapses
    // into a single equality whose children are the ordered union of the
    // component's children. The surviving equality is the first member in
    // artefact order, unless `preferredSurvivors` names a member of the
    // component (so callers can keep a live reference to the equality they
    // just added/moved). Components whose union fails validation are left
    // unmerged rather than throwing.
    public consolidateEqualities(
        layerId?: string,
        preferredSurvivors?: ReadonlySet<Artefact>
    ): void {
        const eqs = this.artefacts.filter(art => art.sortName === "Equality" && (!layerId || art.layerId === layerId));
        if (eqs.length < 2) return;

        const byLayer = new Map<string, Artefact[]>();
        for (const eq of eqs) {
            const list = byLayer.get(eq.layerId);
            if (list) {
                list.push(eq);
            } else {
                byLayer.set(eq.layerId, [eq]);
            }
        }

        const removed = new Set<Artefact>();

        for (const [, list] of byLayer) {
            const n = list.length;
            const parent: number[] = Array.from({ length: n }, (_, i) => i);
            const find = (i: number): number => {
                while (parent[i] !== i) {
                    parent[i] = parent[parent[i]];
                    i = parent[i];
                }
                return i;
            };
            const union = (a: number, b: number): void => {
                const ra = find(a);
                const rb = find(b);
                if (ra !== rb) parent[ra] = rb;
            };

            const childrenLists = list.map(eq => artefactChildren(eq));
            for (let i = 0; i < n; i++) {
                const setI = new Set(childrenLists[i]);
                for (let j = i + 1; j < n; j++) {
                    if (childrenLists[j].some(c => setI.has(c))) {
                        union(i, j);
                    }
                }
            }

            const components = new Map<number, number[]>();
            for (let i = 0; i < n; i++) {
                const r = find(i);
                const comp = components.get(r);
                if (comp) {
                    comp.push(i);
                } else {
                    components.set(r, [i]);
                }
            }

            for (const [, members] of components) {
                if (members.length < 2) continue;

                const combined: Artefact[] = [];
                const seen = new Set<Artefact>();
                for (const mi of members) {
                    for (const child of childrenLists[mi]) {
                        if (!seen.has(child)) {
                            seen.add(child);
                            combined.push(child);
                        }
                    }
                }
                if (combined.length < 2) continue;

                const survivorIdx = members.find(i => preferredSurvivors?.has(list[i])) ?? members[0];
                try {
                    this.validateEqualityDependencies(combined, list[survivorIdx].layerId);
                } catch {
                    continue;
                }

                this.applyEqualityChildren(list[survivorIdx], combined);
                for (const mi of members) {
                    if (mi !== survivorIdx) removed.add(list[mi]);
                }
            }
        }

        if (removed.size > 0) {
            this.artefacts = this.artefacts.filter(art => !removed.has(art));
        }
    }

    private isFocused(artefact: Artefact): boolean {
        if (this.focusedLayerId === null) return true;
        return artefact.layerId === this.focusedLayerId;
    }

    public areDependenciesEqual(a1: Artefact, a2: Artefact): boolean {
        if (a1.sortName !== a2.sortName) {
            return false;
        }

        const keys1 = Object.keys(a1.dependencies);
        const keys2 = Object.keys(a2.dependencies);

        if (keys1.length !== keys2.length) {
            return false;
        }

        for (const k of keys1) {
            if (!Object.prototype.hasOwnProperty.call(a2.dependencies, k)) {
                return false;
            }
            if (a1.dependencies[k] !== a2.dependencies[k]) {
                return false;
            }
        }

        return true;
    }

    public areProvablyEqual(a: Artefact, b: Artefact): boolean {
        return this.areEqual(a, b, a.layerId) || this.areEqual(a, b, b.layerId);
    }

    public mergeArtefacts(a1: Artefact, a2: Artefact): Artefact {
        return this.validatedMutation(() => {
        if (!this.artefacts.includes(a1) || !this.artefacts.includes(a2)) {
            throw new Error("Consistency Check Failed: Both artefacts must exist in the drawing to be merged.");
        }
        if (a1 === a2) {
            throw new Error("Consistency Check Failed: Cannot merge an artefact with itself.");
        }
        if (!this.areDependenciesEqual(a1, a2)) {
            throw new Error("Consistency Check Failed: Cannot merge artefacts with different dependencies or sorts.");
        }

        // Layer hierarchy check: any artefact depending on a1 must allow a2's layerId in its ancestors
        const allowedForA2Layer = a2.layerId;
        for (const art of this.artefacts) {
            if (art === a1 || art === a2) continue;
            for (const depVal of Object.values(art.dependencies)) {
                if (depVal === a1) {
                    const artAllowed = this.getAncestors(art.layerId);
                    if (!artAllowed.has(allowedForA2Layer)) {
                        const a2LayerName = this.layers.get(allowedForA2Layer)?.name || allowedForA2Layer;
                        const artLayerName = this.layers.get(art.layerId)?.name || art.layerId;
                        throw new Error(`Consistency Check Failed: Merging would violate layer hierarchy. Artefact '${art.data.label || art.sortName}' (in layer '${artLayerName}') depends on this artefact, but target layer '${a2LayerName}' is not in its lower ancestor layers.`);
                    }
                }
            }
        }

        // Determine new label: concatenation of old labels separated by ", "
        const label1 = typeof a1.data.label === "string" ? a1.data.label.trim() : "";
        const label2 = typeof a2.data.label === "string" ? a2.data.label.trim() : "";

        let combinedLabel = "";
        if (label1 && label2) {
            combinedLabel = `${label1}, ${label2}`;
        } else if (label1) {
            combinedLabel = label1;
        } else if (label2) {
            combinedLabel = label2;
        }

        // Keep second artefact's datafields and set combined label
        if (combinedLabel) {
            a2.data.label = combinedLabel;
        } else {
            delete a2.data.label;
        }

        // Replace references to a1 with a2 in all artefacts
        for (const art of this.artefacts) {
            if (art === a1) continue;

            for (const [depKey, depVal] of Object.entries(art.dependencies)) {
                if (depVal === a1) {
                    art.dependencies[depKey] = a2;
                }
            }

            if (art.sortName === "Equality") {
                const currentChildren = artefactChildren(art);

                const updatedChildren = currentChildren.map(c => c === a1 ? a2 : c);
                const uniqueChildren = Array.from(new Set(updatedChildren));

                if (art instanceof EqualityArtefact) {
                    art.setChildren(uniqueChildren);
                } else {
                    const newDeps: Record<string, Artefact> = {};
                    uniqueChildren.forEach((child, idx) => {
                        newDeps[`${idx}`] = child;
                    });
                    art.dependencies = newDeps;
                }
            }
        }

        // Clean up any equality artefacts that now have fewer than 2 distinct children
        this.artefacts = this.artefacts.filter(art => {
            if (art.sortName === "Equality") {
                const children = artefactChildren(art);
                return children.length >= 2;
            }
            return true;
        });

        // Remove a1 from drawing
        this.artefacts = this.artefacts.filter(art => art !== a1);

        // Equalities referencing the merged artefact may now share a child
        this.consolidateEqualities();

        return a2;
        });
    }

    clear(keepDefaultRoot: boolean = true): void {
        this.artefacts = [];
        this.layers.clear();
        this.focusedLayerId = null;
        this.ruleFlag = false;
        this.nextArtefactId = 1;
        if (keepDefaultRoot) {
            this.addLayer("root", "Root Layer", null, "#3498db", false);
        }
    }

    public forgetSvgRefs(): void {
        for (const art of this.artefacts) {
            art.svgElement = null;
        }
    }

    /**
     * Replace this drawing's contents with another drawing's state while keeping
     * the instance (and therefore any live references to it). Used to rewind a
     * drawing to a checkpoint taken during proof recording.
     */
    public adoptStateFrom(other: Drawing): void {
        this.artefacts = other.artefacts;
        this.layers = other.layers;
        this.focusedLayerId = other.focusedLayerId;
        this.ruleFlag = other.ruleFlag;
        this.rocqProofStr = other.rocqProofStr;
        this.proofTraceStr = other.proofTraceStr;
        this.nextArtefactId = other.nextArtefactId;
        this.nextLayerId = other.nextLayerId;
        this.sortStore = other.sortStore;
    }
}

export interface LayerData {
    id: string;
    name: string;
    parentId: string | null;
    color: string;
    colorEnabled: boolean;
    visible?: boolean;
}

export interface ArtefactData {
    id: string;
    sortName: string;
    layerId: string;
    dependencies: Record<string, string>;
    data: Record<string, any>;
    visible?: boolean;
}

export interface SavedDrawing {
    name: string;
    layers: LayerData[];
    artefacts: ArtefactData[];
    isRule: boolean;
    isFirstOrder: boolean;
    isReversible: boolean;
    parentName?: string;
    proved?: boolean;
    rocqProof?: string;
    proofTrace?: ProofTrace;
}

/**
 * A remapped rule inside a structure. The rule is resolved on demand from a
 * stored drawing; no copy is persisted in the drawing store.
 */
export interface StructureRuleCopy {
    copyOf: string;
    remap: Record<string, string>;
}

/** A structure rule: a stored rule name, or a remapped virtual copy. */
export type StructureRuleRef = string | StructureRuleCopy;

/** A concrete rule instance available inside a structure. */
export interface RuleInstanceRef {
    /** Internal, deterministic name used by matching, traces and export. */
    name: string;
    /** Name shown in the UI (the source rule's name for a copy). */
    displayName: string;
    /** Stored drawing this instance is resolved from. */
    sourceName: string;
    /** Sort remap for a virtual copy; absent for a stored rule. */
    remap?: Record<string, string>;
}

/**
 * A named algebraic structure. Only its axioms are stored; rules that are
 * provable from them are derived on demand from their proof traces.
 */
export interface StructureDefinition {
    name: string;
    /** Axioms of the structure, including any virtual remapped copies. */
    rules: StructureRuleRef[];
}

/** Canonical key for a structure rule reference, used for deduplication. */
export function structureRuleRefKey(ref: StructureRuleRef): string {
    if (typeof ref === "string") return ref;
    const remap = normalizeSortRemap(ref.remap);
    return `${ref.copyOf}${JSON.stringify(remap)}`;
}

/**
 * Deterministic internal name of a remapped rule instance. The source name is
 * kept as a prefix so the rule-name filter still matches it, and the remap is
 * canonical so imports, traces and exports agree.
 */
export function ruleCopyName(sourceName: string, remap: Record<string, string>): string {
    const normalized = normalizeSortRemap(remap);
    const entries = Object.entries(normalized);
    if (entries.length === 0) return sourceName;
    return `${sourceName} [${entries.map(([from, to]) => `${from}→${to}`).join(", ")}]`;
}

/** Normalize a structure rule reference and reject malformed copies. */
export function normalizeStructureRuleRef(ref: StructureRuleRef): StructureRuleRef {
    if (typeof ref === "string") {
        const trimmed = ref.trim();
        if (!trimmed) {
            throw new Error("Consistency Check Failed: Structure rule names cannot be empty.");
        }
        return trimmed;
    }
    if (!ref || typeof ref !== "object") {
        throw new Error("Consistency Check Failed: Structure rules must be strings or { copyOf, remap } objects.");
    }
    if (typeof ref.copyOf !== "string" || !ref.copyOf.trim()) {
        throw new Error("Consistency Check Failed: A structure rule copy must name its source rule in 'copyOf'.");
    }
    const remap = normalizeSortRemap(ref.remap ?? {});
    if (Object.keys(remap).length === 0) {
        return ref.copyOf.trim();
    }
    return { copyOf: ref.copyOf.trim(), remap };
}

/** A resumable copy of one drawing-store entry, used by proof undo. */
export interface DrawingStoreSnapshotEntry {
    name: string;
    saved: SavedDrawing;
    parentName?: string;
    proved: boolean;
}

export interface DrawingStoreEntry {
    name: string;
    drawing: Drawing;
    parentName?: string;
    proved: boolean;
}

export class DrawingStore {
    private drawings = new SvelteMap<string, Drawing>();
    private meta = new SvelteMap<string, { parentName?: string }>();
    private proved = new SvelteMap<string, boolean>();
    private structures = new SvelteMap<string, StructureDefinition>();

    public checkIsRule(drawing: Drawing): { isRule: boolean; reason?: string } {
        return drawing.checkRuleConditions();
    }

    private static firstOrderFromLayers(layers: Array<{ id: string; parentId: string | null }>): boolean {
        const rootLayers = layers.filter(l => l.parentId === null);
        if (rootLayers.length !== 1) {
            return false;
        }
        const root = rootLayers[0];
        const rootChildren = layers.filter(l => l.parentId === root.id);
        return rootChildren.length === 1;
    }

    public checkIsFirstOrder(drawing: Drawing): boolean {
        if (!drawing.isRule) {
            return false;
        }
        if (!this.checkIsRule(drawing).isRule) {
            return false;
        }
        return DrawingStore.firstOrderFromLayers(drawing.getAllLayers());
    }

    public addDrawing(name: string, drawing: Drawing): Drawing {
        if (!name || !name.trim()) {
            throw new Error("Consistency Check Failed: Drawing name cannot be empty.");
        }
        const trimmedName = name.trim();
        if (this.drawings.has(trimmedName)) {
            throw new Error(`Consistency Check Failed: A drawing named '${trimmedName}' already exists.`);
        }
        if (drawing.isRule) {
            const ruleCheck = this.checkIsRule(drawing);
            if (!ruleCheck.isRule) {
                throw new Error(`Consistency Check Failed: Drawing '${trimmedName}' is marked as a rule but does not satisfy rule conditions: ${ruleCheck.reason}`);
            }
        }
        this.drawings.set(trimmedName, drawing);
        return drawing;
    }

    public markAsRule(name: string, isRule: boolean): void {
        const drawing = this.drawings.get(name);
        if (!drawing) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        drawing.setIsRule(isRule);
    }

    public setDrawingProved(name: string, proved: boolean): void {
        if (!this.drawings.has(name)) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        this.proved.set(name, proved);
    }

    public static drawingToSavedDrawing(name: string, drawing: Drawing): SavedDrawing {
        const trimmedName = (name || "Drawing").trim() || "Drawing";
        const markedAsRule = drawing.isRule;

        const artefacts = drawing.getArtefacts();

        const layersData: LayerData[] = drawing.getAllLayers().map(l => ({
            id: l.id,
            name: l.name,
            parentId: l.parentId,
            color: l.color,
            colorEnabled: l.colorEnabled,
            visible: l.visible
        }));

        const artefactsData: ArtefactData[] = artefacts.map(art => {
            const serializedDeps: Record<string, string> = {};
            for (const [key, val] of Object.entries(art.dependencies)) {
                if (val) {
                    serializedDeps[key] = val.id;
                }
            }

            return {
                id: art.id,
                sortName: art.sortName,
                layerId: art.layerId,
                dependencies: serializedDeps,
                data: JSON.parse(JSON.stringify(art.data)),
                visible: art.visible
            };
        });

        return {
            name: trimmedName,
            layers: layersData,
            artefacts: artefactsData,
            isRule: markedAsRule,
            isFirstOrder: markedAsRule && DrawingStore.firstOrderFromLayers(layersData),
            isReversible: drawing.isReversible,
            rocqProof: drawing.rocqProof ?? undefined,
            proofTrace: drawing.proofTrace ?? undefined
        };
    }

    public static hydrateDrawing(savedDrawing: SavedDrawing, sortStore: SortStore): Drawing {
        const drawing = new Drawing(sortStore);
        drawing.clear(false);

        processWhenReady(
            savedDrawing.layers,
            lData => lData.parentId === null || drawing.getLayer(lData.parentId) !== undefined,
            lData => {
                drawing.addLayer(lData.id, lData.name, lData.parentId, lData.color, lData.colorEnabled, lData.visible ?? true);
            },
            () => {
                throw new Error(`Consistency Check Failed: Could not restore layer hierarchy for drawing '${savedDrawing.name}'.`);
            }
        );

        const createdArtefacts = new Map<string, Artefact>();

        const resolveDeps = (artData: ArtefactData): Record<string, Artefact> | null => {
            const resolvedDeps: Record<string, Artefact> = {};
            for (const [depKey, depVal] of Object.entries(artData.dependencies)) {
                if (!createdArtefacts.has(depVal)) {
                    return null;
                }
                resolvedDeps[depKey] = createdArtefacts.get(depVal)!;
            }
            return resolvedDeps;
        };

        processWhenReady(
            savedDrawing.artefacts,
            artData => resolveDeps(artData) !== null,
            artData => {
                createdArtefacts.set(artData.id, drawing.adoptArtefact(
                    artData.id,
                    artData.sortName,
                    resolveDeps(artData)!,
                    artData.data,
                    artData.layerId,
                    artData.visible ?? true
                ));
            },
            () => {
                throw new Error(`Consistency Check Failed: Could not resolve dependencies for drawing '${savedDrawing.name}'.`);
            }
        );

        // Saved artefacts are adopted directly so dependency order need not
        // match equation order; validate once the whole drawing exists.
        drawing.validateDrawingEquations();
        drawing.setIsRule(savedDrawing.isRule);
        drawing.setIsReversible(savedDrawing.isReversible);
        drawing.setRocqProof(savedDrawing.rocqProof ?? null);
        drawing.setProofTrace(savedDrawing.proofTrace ?? null);
        return drawing;
    }

    public static cloneDrawing(source: Drawing, sortStore: SortStore): Drawing {
        return DrawingStore.hydrateDrawing(DrawingStore.drawingToSavedDrawing("Clone", source), sortStore);
    }

    public exportDrawingJSON(name: string): string {
        const drawing = this.drawings.get(name);
        if (!drawing) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        const saved = DrawingStore.drawingToSavedDrawing(name, drawing);
        const parentName = this.meta.get(name)?.parentName;
        if (parentName) {
            saved.parentName = parentName;
        }
        if (this.proved.has(name)) {
            saved.proved = this.proved.get(name)!;
        }
        return JSON.stringify(saved, null, 2);
    }

    public exportDrawingsJSON(names?: string[]): string {
        let drawings: SavedDrawing[];
        if (names) {
            drawings = names.map(name => {
                const drawing = this.drawings.get(name);
                if (!drawing) {
                    throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
                }
                const saved = DrawingStore.drawingToSavedDrawing(name, drawing);
                const parentName = this.meta.get(name)?.parentName;
                if (parentName) {
                    saved.parentName = parentName;
                }
                if (this.proved.has(name)) {
                    saved.proved = this.proved.get(name)!;
                }
                return saved;
            });
        } else {
            drawings = Array.from(this.drawings.keys()).map(name => {
                const saved = DrawingStore.drawingToSavedDrawing(name, this.drawings.get(name)!);
                const parentName = this.meta.get(name)?.parentName;
                if (parentName) {
                    saved.parentName = parentName;
                }
                if (this.proved.has(name)) {
                    saved.proved = this.proved.get(name)!;
                }
                return saved;
            });
        }
        return JSON.stringify({ drawings }, null, 2);
    }

    private static parseImportJSON(jsonString: string): unknown {
        let parsed: unknown;
        try {
            parsed = JSON.parse(jsonString);
        } catch (err) {
            throw new Error(`Consistency Check Failed: Invalid JSON format: ${(err as Error).message}`);
        }
        return parsed;
    }

    private static validateAndBuildDrawing(parsed: unknown): SavedDrawing {
        if (!parsed || typeof parsed !== "object") {
            throw new Error("Consistency Check Failed: Invalid JSON structure for drawing.");
        }
        const p = parsed as Record<string, unknown>;

        if (!p.name || typeof p.name !== "string" || !p.name.trim()) {
            throw new Error("Consistency Check Failed: Missing or invalid 'name' attribute in imported drawing.");
        }

        if (!Array.isArray(p.layers)) {
            throw new Error("Consistency Check Failed: Missing or invalid 'layers' array in imported drawing.");
        }

        if (!Array.isArray(p.artefacts)) {
            throw new Error("Consistency Check Failed: Missing or invalid 'artefacts' array in imported drawing.");
        }

        const trimmedName = p.name.trim();

        for (const layer of p.layers) {
            if (!layer || typeof layer.id !== "string" || typeof layer.name !== "string") {
                throw new Error("Consistency Check Failed: Invalid layer structure in imported drawing.");
            }
        }

        for (const art of p.artefacts) {
            if (!art || typeof art.id !== "string" || typeof art.sortName !== "string" || typeof art.layerId !== "string" || !art.dependencies || typeof art.dependencies !== "object" || !art.data || typeof art.data !== "object") {
                throw new Error("Consistency Check Failed: Invalid artefact structure in imported drawing.");
            }
        }

        const markedAsRule = !!p.isRule;

        if (markedAsRule) {
            const check = checkRuleStructure(p.layers);
            if (!check.isRule) {
                throw new Error(`Consistency Check Failed: Imported drawing '${trimmedName}' is marked as a rule but does not satisfy rule conditions: ${check.reason}`);
            }
        }

        return {
            name: trimmedName,
            // Older archives omit `visible`; hydration treats a missing flag as
            // visible, so normalize here too or canonical comparisons would
            // mistake such drawings for structurally different ones.
            layers: (p.layers as LayerData[]).map(layer => ({
                ...layer,
                visible: layer.visible ?? true
            })),
            artefacts: (p.artefacts as ArtefactData[]).map(art => ({
                ...art,
                visible: art.visible ?? true
            })),
            isRule: markedAsRule,
            isFirstOrder: markedAsRule && DrawingStore.firstOrderFromLayers(p.layers),
            isReversible: markedAsRule && !!p.isReversible,
            parentName: typeof p.parentName === 'string' ? p.parentName : undefined,
            proved: p.proved === true,
            rocqProof: typeof p.rocqProof === 'string' ? p.rocqProof : undefined,
            proofTrace: normalizeProofTrace(p.proofTrace) ?? undefined
        };
    }

    /** First name derived from `requestedName` not used in the store or reserved elsewhere. */
    public suggestUniqueName(requestedName: string, reservedNames: Iterable<string> = []): string {
        const reserved = new Set(reservedNames);
        if (!this.drawings.has(requestedName) && !reserved.has(requestedName)) {
            return requestedName;
        }
        let i = 1;
        while (this.drawings.has(`${requestedName} (${i})`) || reserved.has(`${requestedName} (${i})`)) {
            i++;
        }
        return `${requestedName} (${i})`;
    }

    private uniqueName(requestedName: string): string {
        return this.suggestUniqueName(requestedName);
    }

    /**
     * Inspect an imported drawing without mutating the store. Reports whether
     * the name is new, an exact duplicate, a data-only collision or a
     * structural collision, and suggests a non-conflicting name.
     */
    public inspectDrawingImport(
        parsed: unknown,
        _sortStore: SortStore,
        reservedNames: Iterable<string> = []
    ): {
        requestedName: string;
        suggestedName: string;
        collision: 'new' | 'duplicate' | 'dataOnly' | 'structural' | 'proofOnly';
        proofDiffers: boolean;
        traceDiffers: boolean;
        built: SavedDrawing;
        existing?: SavedDrawing;
    } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const requestedName = built.name;
        const reserved = new Set(reservedNames);
        const inStore = this.drawings.has(requestedName);
        if (!inStore && !reserved.has(requestedName)) {
            return { requestedName, suggestedName: requestedName, collision: 'new', proofDiffers: false, traceDiffers: false, built };
        }

        const suggestedName = this.suggestUniqueName(requestedName, reserved);
        if (!inStore) {
            // Another drawing in the same archive already reserved the name.
            return { requestedName, suggestedName, collision: 'structural', proofDiffers: false, traceDiffers: false, built };
        }

        const existing = DrawingStore.validateAndBuildDrawing(
            JSON.parse(this.exportDrawingJSON(requestedName))
        );
        const proofDiffers = existing.rocqProof !== built.rocqProof;
        const traceDiffers = !proofTracesEqual(existing.proofTrace, built.proofTrace);
        // Rules that only differ in their recorded proof (script and/or trace)
        // are otherwise identical; the import dialog offers which side to keep.
        if (DrawingStore.canonicalDrawing(existing, false, true) === DrawingStore.canonicalDrawing(built, false, true)) {
            if (proofDiffers || traceDiffers) {
                return {
                    requestedName,
                    suggestedName,
                    collision: 'proofOnly',
                    proofDiffers,
                    traceDiffers,
                    built,
                    existing
                };
            }
            return { requestedName, suggestedName, collision: 'duplicate', proofDiffers, traceDiffers, built, existing };
        }
        if (DrawingStore.canonicalDrawing(existing, true, true) === DrawingStore.canonicalDrawing(built, true, true)) {
            return { requestedName, suggestedName, collision: 'dataOnly', proofDiffers, traceDiffers, built, existing };
        }
        return { requestedName, suggestedName, collision: 'structural', proofDiffers, traceDiffers, built, existing };
    }

    private storeImportedDrawing(parsed: unknown, sortStore: SortStore): { name: string; requestedName: string; renamed: boolean } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const requestedName = built.name;
        const actualName = this.uniqueName(requestedName);
        const renamed = actualName !== requestedName;
        const live = DrawingStore.hydrateDrawing(built, sortStore);
        live.consolidateEqualities();
        this.drawings.set(actualName, live);
        if (built.parentName) {
            this.meta.set(actualName, { parentName: built.parentName });
        }
        if (built.proved) {
            this.proved.set(actualName, true);
        }
        return { name: actualName, requestedName, renamed };
    }

    public importDrawingJSON(jsonString: string, sortStore: SortStore): { name: string; requestedName: string; renamed: boolean } {
        return this.storeImportedDrawing(DrawingStore.parseImportJSON(jsonString), sortStore);
    }

    public importDrawingsJSON(jsonString: string, sortStore: SortStore): { names: string[]; renames: Array<{ requested: string; actual: string }> } {
        const parsed = DrawingStore.parseImportJSON(jsonString);
        const parsedRecord = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;

        if (parsedRecord && Array.isArray(parsedRecord.drawings)) {
            const names: string[] = [];
            const renames: Array<{ requested: string; actual: string }> = [];
            for (const item of parsedRecord.drawings) {
                const result = this.storeImportedDrawing(item, sortStore);
                names.push(result.name);
                if (result.renamed) {
                    renames.push({ requested: result.requestedName, actual: result.name });
                }
            }
            return { names, renames };
        }

        const result = this.storeImportedDrawing(parsed, sortStore);
        return {
            names: [result.name],
            renames: result.renamed ? [{ requested: result.requestedName, actual: result.name }] : []
        };
    }

    private static stableStringify(value: unknown): string {
        if (Array.isArray(value)) {
            return `[${value.map(item => DrawingStore.stableStringify(item)).join(',')}]`;
        }
        if (value && typeof value === "object") {
            const entries = Object.entries(value as Record<string, unknown>)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, item]) => `${JSON.stringify(key)}:${DrawingStore.stableStringify(item)}`);
            return `{${entries.join(',')}}`;
        }
        return JSON.stringify(value) ?? 'null';
    }

    private static canonicalDrawing(saved: SavedDrawing, ignoreData: boolean, ignoreProofs = false): string {
        const base = ignoreProofs
            ? (({ rocqProof: _proof, proofTrace: _trace, ...rest }) => rest)(saved)
            : saved;
        const canonical: SavedDrawing = {
            ...base,
            layers: saved.layers,
            artefacts: saved.artefacts.map(art => ({
                ...art,
                data: ignoreData ? {} : art.data
            }))
        };
        return DrawingStore.stableStringify(canonical);
    }

    private storeHydratedDrawing(name: string, built: SavedDrawing, sortStore: SortStore): void {
        const live = DrawingStore.hydrateDrawing(built, sortStore);
        live.consolidateEqualities();
        this.drawings.set(name, live);
        if (built.parentName) {
            this.meta.set(name, { parentName: built.parentName });
        } else {
            this.meta.delete(name);
        }
        if (built.proved) {
            this.proved.set(name, true);
        } else {
            this.proved.delete(name);
        }
    }

    /**
     * Import one drawing using the merge policy requested for HRX archives.
     * Exact duplicates are skipped; drawings differing only in artefact data are
     * handed to `resolveConflict`; structurally different drawings are renamed.
     */
    public importSavedDrawingWithPolicy(
        parsed: unknown,
        sortStore: SortStore,
        resolveConflict: (name: string, existing: SavedDrawing, imported: SavedDrawing) => 'keepExisting' | 'keepImported'
    ): { name: string; requestedName: string; action: 'added' | 'renamed' | 'kept' | 'replaced' } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const requestedName = built.name;

        if (!this.drawings.has(requestedName)) {
            const actualName = this.uniqueName(requestedName);
            this.storeHydratedDrawing(actualName, built, sortStore);
            return {
                name: actualName,
                requestedName,
                action: actualName === requestedName ? 'added' : 'renamed'
            };
        }

        const existing = DrawingStore.validateAndBuildDrawing(
            JSON.parse(this.exportDrawingJSON(requestedName))
        );
        if (DrawingStore.canonicalDrawing(existing, false) === DrawingStore.canonicalDrawing(built, false)) {
            return { name: requestedName, requestedName, action: 'kept' };
        }
        if (DrawingStore.canonicalDrawing(existing, true) === DrawingStore.canonicalDrawing(built, true)) {
            const choice = resolveConflict(requestedName, existing, built);
            if (choice === 'keepExisting') {
                return { name: requestedName, requestedName, action: 'kept' };
            }
            this.storeHydratedDrawing(requestedName, built, sortStore);
            return { name: requestedName, requestedName, action: 'replaced' };
        }

        const actualName = this.uniqueName(requestedName);
        this.storeHydratedDrawing(actualName, built, sortStore);
        return { name: actualName, requestedName, action: 'renamed' };
    }

    /**
     * Import one drawing using the decision made in the HRX preview dialog.
     * Unlike `importSavedDrawingWithPolicy`, this never prompts and never
     * silently renames: the caller specifies exactly what to do.
     */
    public importSavedDrawingWithDecision(
        parsed: unknown,
        sortStore: SortStore,
        decision: { kind: 'add' | 'replace' | 'rename'; name?: string }
    ): { name: string; action: 'added' | 'replaced' | 'renamed' } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const name = decision.kind === 'replace' ? built.name : (decision.name ?? '').trim();
        if (!name) {
            throw new Error("Consistency Check Failed: Renamed drawing must have a non-empty name.");
        }
        this.storeHydratedDrawing(name, built, sortStore);
        return {
            name,
            action: decision.kind === 'rename' ? 'renamed' : decision.kind === 'replace' ? 'replaced' : 'added'
        };
    }

    /**
     * Apply a proof-only import choice: the drawing is structurally identical to
     * the workspace one, so only its recorded proof script and trace are taken
     * from the archive (or kept from the workspace when `useImported` is false).
     */
    public importSavedDrawingWithProofChoice(
        parsed: unknown,
        sortStore: SortStore,
        useImported: boolean
    ): { name: string; action: 'replaced' } {
        const built = DrawingStore.validateAndBuildDrawing(parsed);
        const name = built.name;
        const existing = DrawingStore.validateAndBuildDrawing(
            JSON.parse(this.exportDrawingJSON(name))
        );
        const merged: SavedDrawing = {
            ...built,
            rocqProof: useImported ? built.rocqProof : existing.rocqProof,
            proofTrace: useImported ? built.proofTrace : existing.proofTrace
        };
        this.storeHydratedDrawing(name, merged, sortStore);
        return { name, action: 'replaced' };
    }

    public getDrawing(name: string): DrawingStoreEntry | undefined {
        const drawing = this.drawings.get(name);
        if (!drawing) {
            return undefined;
        }
        return {
            name,
            drawing,
            parentName: this.meta.get(name)?.parentName,
            proved: !!this.proved.get(name)
        };
    }

    public getAllDrawings(): DrawingStoreEntry[] {
        return Array.from(this.drawings.keys()).map(name => ({
            name,
            drawing: this.drawings.get(name)!,
            parentName: this.meta.get(name)?.parentName,
            proved: !!this.proved.get(name)
        }));
    }

    public getAllNames(): string[] {
        return Array.from(this.drawings.keys());
    }

    /**
     * Materialize a rule instance. Stored rules are returned as-is; a virtual
     * copy is cloned from its source with every artefact sort remapped. The
     * clone is intentionally not added to the store.
     */
    public instantiateRule(ref: RuleInstanceRef, sortStore: SortStore): Drawing | undefined {
        const source = this.drawings.get(ref.sourceName);
        if (!source) return undefined;
        if (!ref.remap || Object.keys(ref.remap).length === 0) {
            return source;
        }
        const saved = DrawingStore.drawingToSavedDrawing(ref.name, source);
        saved.artefacts = saved.artefacts.map(artefact => ({
            ...artefact,
            sortName: remapSortName(artefact.sortName, ref.remap)
        }));
        // The source script and trace name the original sorts and rules, so
        // they are not inherited by the remapped instance.
        saved.rocqProof = undefined;
        saved.proofTrace = undefined;
        return DrawingStore.hydrateDrawing(saved, sortStore);
    }

    /**
     * Resolve a rule name used by a proof trace. Stored drawings win; otherwise
     * the name is looked up among the virtual instances of every structure.
     */
    public resolveRuleInstanceByName(name: string, sortStore: SortStore): Drawing | undefined {
        const stored = this.drawings.get(name);
        if (stored) return stored;
        for (const structure of this.structures.values()) {
            const instance = this.getStructureRuleInstances(structure.name, sortStore).get(name);
            if (instance) {
                return this.instantiateRule(instance, sortStore);
            }
        }
        return undefined;
    }

    private static normalizeStructureRules(rules: StructureRuleRef[]): StructureRuleRef[] {
        if (!Array.isArray(rules)) {
            throw new Error("Consistency Check Failed: Structure rules must be an array.");
        }
        const seen = new Set<string>();
        const normalized: StructureRuleRef[] = [];
        for (const rule of rules) {
            const normalizedRule = normalizeStructureRuleRef(rule);
            const key = structureRuleRefKey(normalizedRule);
            if (!seen.has(key)) {
                seen.add(key);
                normalized.push(normalizedRule);
            }
        }
        return normalized;
    }

    private static copyStructureRules(rules: StructureRuleRef[]): StructureRuleRef[] {
        return rules.map(rule => typeof rule === "string"
            ? rule
            : { copyOf: rule.copyOf, remap: { ...rule.remap } });
    }

    public getStructures(): StructureDefinition[] {
        return Array.from(this.structures.values()).map(structure => ({
            name: structure.name,
            rules: DrawingStore.copyStructureRules(structure.rules)
        }));
    }

    public getStructure(name: string): StructureDefinition | undefined {
        const structure = this.structures.get(name);
        return structure
            ? { name: structure.name, rules: DrawingStore.copyStructureRules(structure.rules) }
            : undefined;
    }

    /**
     * Add or replace a structure. Returns whether the definition was added,
     * replaced, or was already present unchanged.
     */
    public setStructure(name: string, rules: StructureRuleRef[]): "added" | "replaced" | "kept" {
        const trimmedName = name.trim();
        if (!trimmedName) {
            throw new Error("Consistency Check Failed: Structure name cannot be empty.");
        }
        const normalizedRules = DrawingStore.normalizeStructureRules(rules);
        for (const ruleRef of normalizedRules) {
            if (typeof ruleRef === "string") continue;
            const source = this.drawings.get(ruleRef.copyOf);
            if (!source) {
                throw new Error(`Consistency Check Failed: Rule copy source '${ruleRef.copyOf}' does not exist.`);
            }
            if (!source.isRule) {
                throw new Error(`Consistency Check Failed: Rule copy source '${ruleRef.copyOf}' is not a rule.`);
            }
            const usedSorts = new Set(source.getArtefacts().map(artefact => artefact.sortName));
            for (const [from, to] of Object.entries(ruleRef.remap)) {
                if (from === "Equality" || to === "Equality") {
                    throw new Error("Consistency Check Failed: The built-in Equality sort cannot be remapped.");
                }
                if (!usedSorts.has(from)) {
                    throw new Error(`Consistency Check Failed: Rule '${ruleRef.copyOf}' does not use sort '${from}'.`);
                }
            }
        }
        const existing = this.structures.get(trimmedName);
        if (!existing) {
            this.structures.set(trimmedName, { name: trimmedName, rules: normalizedRules });
            return "added";
        }
        const unchanged = existing.rules.length === normalizedRules.length &&
            existing.rules.every((rule, index) =>
                structureRuleRefKey(rule) === structureRuleRefKey(normalizedRules[index]));
        if (!unchanged) {
            this.structures.set(trimmedName, { name: trimmedName, rules: normalizedRules });
        }
        return unchanged ? "kept" : "replaced";
    }

    /**
     * Closes a structure over its listed axioms, proof traces, and reversible
     * second-order rules. A reversible rule is available as soon as every sort
     * outside its conclusion layer is available; making it available also makes
     * its conclusion sorts available, so definitions can introduce new sorts.
     * Proof-derived rules do not contribute sorts, matching the historical
     * "listed axioms only" behaviour of `getStructureSortNames`.
     *
     * An explicitly declared rule copy seeds a remap family: every stored rule
     * that mentions a remapped sort also has a virtual instance under the same
     * remap, available by the usual proof-trace and reversibility closure.
     */
    private computeStructureAvailability(name: string, sortStore?: SortStore): {
        ruleNames: Set<string>;
        sortNames: Set<string>;
        instances: Map<string, RuleInstanceRef>;
    } {
        const ruleNames = new Set<string>();
        const sortNames = new Set<string>(["Equality"]);
        const instances = new Map<string, RuleInstanceRef>();
        const structure = this.structures.get(name);
        if (!structure) {
            return { ruleNames, sortNames, instances };
        }

        const rules = this.getAllDrawings().filter(entry => entry.drawing.isRule);
        const rulesByName = new Map(rules.map(entry => [entry.name, entry]));
        const remappedSorts = (drawing: Drawing, remap: Record<string, string>): string[] =>
            drawing.getArtefacts().map(artefact => remapSortName(artefact.sortName, remap));
        const mentionsAny = (drawing: Drawing, sorts: Set<string>): boolean =>
            drawing.getArtefacts().some(artefact => sorts.has(artefact.sortName));

        const addInstance = (ref: RuleInstanceRef, contributeSorts: boolean): boolean => {
            const inserted = !instances.has(ref.name);
            if (inserted) {
                instances.set(ref.name, ref);
                ruleNames.add(ref.name);
            }
            if (contributeSorts) {
                const entry = rulesByName.get(ref.sourceName);
                if (entry) {
                    for (const sortName of remappedSorts(entry.drawing, ref.remap ?? {})) {
                        sortNames.add(sortName);
                    }
                }
            }
            return inserted;
        };

        // Explicitly listed stored rules.
        for (const ruleRef of structure.rules) {
            if (typeof ruleRef !== "string") continue;
            const entry = rulesByName.get(ruleRef);
            if (!entry) continue;
            addInstance({
                name: ruleRef,
                displayName: ruleRef,
                sourceName: ruleRef
            }, true);
        }

        // Remap families seeded by explicit copies. Each family knows every
        // stored rule it can instantiate, but nothing is cloned until used.
        const families = structure.rules
            .filter((ruleRef): ruleRef is StructureRuleCopy => typeof ruleRef !== "string")
            .map(ruleRef => {
                const remap = normalizeSortRemap(ruleRef.remap);
                const domain = new Set(Object.keys(remap));
                const familyRefs = new Map<string, RuleInstanceRef>();
                for (const entry of rules) {
                    if (!mentionsAny(entry.drawing, domain)) continue;
                    familyRefs.set(entry.name, {
                        name: ruleCopyName(entry.name, remap),
                        displayName: entry.name,
                        sourceName: entry.name,
                        remap
                    });
                }
                return { sourceName: ruleRef.copyOf, remap, familyRefs };
            });

        for (const family of families) {
            const entry = rulesByName.get(family.sourceName);
            if (!entry) continue;
            addInstance({
                name: ruleCopyName(family.sourceName, family.remap),
                displayName: family.sourceName,
                sourceName: family.sourceName,
                remap: family.remap
            }, true);
        }

        const expandSortDependencies = (): boolean => {
            if (!sortStore) return false;
            let added = false;
            const pending = [...sortNames];
            while (pending.length > 0) {
                const sortName = pending.pop()!;
                const definition = sortStore.getSort(sortName);
                if (!definition) continue;
                for (const dependency of Object.values(definition.dependencies)) {
                    if (!sortNames.has(dependency)) {
                        sortNames.add(dependency);
                        pending.push(dependency);
                        added = true;
                    }
                }
            }
            return added;
        };

        type RemapFamily = (typeof families)[number];
        const transportUsed = (used: string, family: RemapFamily): string =>
            family.familyRefs.get(used)?.name ?? used;

        let changed = true;
        while (changed) {
            changed = expandSortDependencies();
            for (const entry of rules) {
                if (ruleNames.has(entry.name)) continue;

                // Check the reversible condition first: a rule that qualifies
                // must contribute its conclusion sorts even when it also has
                // an already-satisfied proof trace.
                if (entry.drawing.isReversible) {
                    const requiredSorts = reversibleNonConclusionSortNames(entry.drawing);
                    if (requiredSorts &&
                        [...requiredSorts].every(sortName => sortNames.has(sortName))) {
                        addInstance({
                            name: entry.name,
                            displayName: entry.name,
                            sourceName: entry.name
                        }, true);
                        changed = true;
                        continue;
                    }
                }

                const trace = entry.drawing.proofTrace;
                if (trace && trace.usedRuleNames.every(used => ruleNames.has(used))) {
                    if (addInstance({
                        name: entry.name,
                        displayName: entry.name,
                        sourceName: entry.name
                    }, false)) {
                        changed = true;
                    }
                }
            }

            for (const family of families) {
                for (const [sourceName, ref] of family.familyRefs) {
                    if (ruleNames.has(ref.name)) continue;
                    const entry = rulesByName.get(sourceName)!;
                    if (entry.drawing.isReversible) {
                        const requiredSorts = reversibleNonConclusionSortNames(entry.drawing);
                        if (requiredSorts &&
                            [...requiredSorts]
                                .map(sortName => remapSortName(sortName, family.remap))
                                .every(sortName => sortNames.has(sortName))) {
                            addInstance(ref, true);
                            changed = true;
                            continue;
                        }
                    }
                    const trace = entry.drawing.proofTrace;
                    if (trace &&
                        trace.usedRuleNames.every(used =>
                            ruleNames.has(transportUsed(used, family)))) {
                        if (addInstance(ref, false)) {
                            changed = true;
                        }
                    }
                }
            }
        }
        expandSortDependencies();
        return { ruleNames, sortNames, instances };
    }

    /**
     * Rules available in a structure: the listed axioms, every rule whose
     * recorded proof only uses available rules, and every reversible
     * second-order rule whose non-conclusion sorts are all available.
     */
    public getStructureRuleNames(name: string, sortStore?: SortStore): Set<string> {
        return this.computeStructureAvailability(name, sortStore).ruleNames;
    }

    /** Available rule instances, including virtual remapped copies. */
    public getStructureRuleInstances(name: string, sortStore?: SortStore): Map<string, RuleInstanceRef> {
        return this.computeStructureAvailability(name, sortStore).instances;
    }

    /**
     * Sorts shown in the artefact panel for a structure: those introduced by
     * the listed axioms and by automatically available reversible rules, plus
     * their transitive dependencies. Proof-derived rules do not add sorts.
     * Equality is always available.
     */
    public getStructureSortNames(name: string, sortStore: SortStore): Set<string> {
        return this.computeStructureAvailability(name, sortStore).sortNames;
    }

    // Drawings are displayed as a forest: roots first, then each drawing's
    // children. Ordering therefore only makes sense among siblings, so a
    // missing parent is treated as a root (matching the drawings panel).
    private effectiveParentName(name: string): string | undefined {
        const parentName = this.meta.get(name)?.parentName;
        return parentName && this.drawings.has(parentName) ? parentName : undefined;
    }

    private siblingNames(name: string): string[] {
        if (!this.drawings.has(name)) {
            return [];
        }
        const parentName = this.effectiveParentName(name);
        return Array.from(this.drawings.keys())
            .filter(other => this.effectiveParentName(other) === parentName);
    }

    public canMoveDrawing(name: string, delta: -1 | 1): boolean {
        if (!this.drawings.has(name)) {
            return false;
        }
        const siblings = this.siblingNames(name);
        const idx = siblings.indexOf(name);
        return idx !== -1 && idx + delta >= 0 && idx + delta < siblings.length;
    }

    public moveDrawing(name: string, delta: -1 | 1): void {
        if (!this.drawings.has(name)) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        const siblings = this.siblingNames(name);
        const idx = siblings.indexOf(name);
        const neighbourIdx = idx + delta;
        if (idx === -1 || neighbourIdx < 0 || neighbourIdx >= siblings.length) {
            return;
        }
        const names = Array.from(this.drawings.keys());
        const a = names.indexOf(name);
        const b = names.indexOf(siblings[neighbourIdx]);
        [names[a], names[b]] = [names[b], names[a]];
        // SvelteMap has no move operation: rebuild it in place so reactivity is
        // preserved (reassigning the field would not notify its readers).
        const entries = names.map(n => [n, this.drawings.get(n)!] as const);
        this.drawings.clear();
        for (const [n, drawing] of entries) {
            this.drawings.set(n, drawing);
        }
    }

    public renameDrawing(oldName: string, newName: string): Drawing {
        const drawing = this.drawings.get(oldName);
        if (!drawing) {
            throw new Error(`Consistency Check Failed: Drawing '${oldName}' does not exist.`);
        }
        const trimmed = newName.trim();
        if (!trimmed) {
            throw new Error("Consistency Check Failed: Drawing name cannot be empty.");
        }
        if (trimmed === oldName) {
            return drawing;
        }
        if (this.drawings.has(trimmed)) {
            throw new Error(`Consistency Check Failed: A drawing named '${trimmed}' already exists.`);
        }
        this.drawings.delete(oldName);
        this.drawings.set(trimmed, drawing);
        const m = this.meta.get(oldName);
        if (m) {
            this.meta.delete(oldName);
            this.meta.set(trimmed, m);
        }
        if (this.proved.has(oldName)) {
            const p = this.proved.get(oldName)!;
            this.proved.delete(oldName);
            this.proved.set(trimmed, p);
        }
        for (const [childName, child] of Array.from(this.meta.entries())) {
            if (child.parentName === oldName) {
                this.meta.set(childName, { parentName: trimmed });
            }
        }
        return drawing;
    }

    public deleteDrawing(name: string): boolean {
        const children: string[] = [];
        for (const [childName, child] of this.meta) {
            if (child.parentName === name) {
                children.push(childName);
            }
        }
        for (const childName of children) {
            this.deleteDrawing(childName);
        }
        const removed = this.drawings.delete(name);
        this.meta.delete(name);
        this.proved.delete(name);
        return removed;
    }

    public setDrawingParent(name: string, parentName: string): void {
        if (!this.drawings.has(name)) {
            throw new Error(`Consistency Check Failed: Drawing '${name}' does not exist.`);
        }
        this.meta.set(name, { parentName });
    }

    public clear(): void {
        this.drawings.clear();
        this.meta.clear();
        this.proved.clear();
        this.structures.clear();
    }

    /** Serialize every drawing-store entry, including its tree metadata. */
    public snapshotDrawings(): DrawingStoreSnapshotEntry[] {
        return this.getAllDrawings().map(entry => ({
            name: entry.name,
            saved: DrawingStore.drawingToSavedDrawing(entry.name, entry.drawing),
            parentName: entry.parentName,
            proved: entry.proved
        }));
    }

    /**
     * Rewind the store to a snapshot taken by `snapshotDrawings`. Existing
     * drawings are updated in place so live references stay valid, drawings
     * created after the snapshot are removed, and the original order is
     * restored.
     */
    public restoreDrawingsSnapshot(entries: DrawingStoreSnapshotEntry[], sortStore: SortStore): void {
        const keep = new Set(entries.map(entry => entry.name));
        for (const name of this.getAllNames()) {
            if (!keep.has(name)) {
                this.deleteDrawing(name);
            }
        }

        const ordered = new Map<string, Drawing>();
        for (const entry of entries) {
            const rebuilt = DrawingStore.hydrateDrawing(entry.saved, sortStore);
            const live = this.drawings.get(entry.name);
            if (live) {
                live.adoptStateFrom(rebuilt);
                ordered.set(entry.name, live);
            } else {
                ordered.set(entry.name, rebuilt);
            }
            this.meta.delete(entry.name);
            if (entry.parentName) {
                this.meta.set(entry.name, { parentName: entry.parentName });
            }
            if (entry.proved) {
                this.proved.set(entry.name, true);
            } else {
                this.proved.delete(entry.name);
            }
        }

        // Rebuild the map so the drawings panel sees the snapshot order again.
        this.drawings.clear();
        for (const [name, live] of ordered) {
            this.drawings.set(name, live);
        }
    }
}

export interface RuleApplication {
    matchedArtefacts: Map<Artefact, Artefact>;
    hostArtefacts: Set<Artefact>;
}

function extractEqualityConstraints(rule: Drawing): Array<{ children: Artefact[] }> {
    const rootLayerIds = rule.getAllLayers()
        .filter(l => l.parentId === null)
        .map(l => l.id);
    return rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && rootLayerIds.includes(a.layerId))
        .map(a => ({
            children: artefactChildren(a)
        }))
        .filter(c => c.children.length >= 2);
}

function findRuleApplicationsInternal(
    host: Drawing,
    sortStore: SortStore,
    sortRank: Map<string, number>,
    patternArts: Artefact[],
    equalityConstraints: Array<{ children: Artefact[] }>,
    options: Required<MatchOptions>,
    maxApplications = Infinity
): RuleApplication[] {
    const { injective, flexible, mustInvolve } = options;
    const resultLimit = Number.isFinite(maxApplications) && maxApplications > 0
        ? Math.floor(maxApplications)
        : Infinity;

    // Applied before deduplication: with flexible matching, the representative
    // kept for an equivalence class must itself be one that involves every
    // required artefact.
    const involvesAll = (result: RuleApplication): boolean =>
        mustInvolve.every(a => result.hostArtefacts.has(a));

    if (patternArts.length === 0) {
        const empty: RuleApplication = { matchedArtefacts: new Map(), hostArtefacts: new Set() };
        return involvesAll(empty) ? [empty] : [];
    }

    const patternSet = new Set<Artefact>(patternArts);
    const applicableConstraints = equalityConstraints
        .filter(c => c.children.every(child => patternSet.has(child)));

    const rootLayerIds = host.getAllLayers()
        .filter(l => l.parentId === null)
        .map(l => l.id);
    const hostCandidates = host.getArtefacts().filter(a => rootLayerIds.includes(a.layerId));
    const candidatesBySort = new Map<string, Artefact[]>();
    for (const cand of hostCandidates) {
        let list = candidatesBySort.get(cand.sortName);
        if (!list) {
            list = [];
            candidatesBySort.set(cand.sortName, list);
        }
        list.push(cand);
    }
    const candidatesOf = (a: Artefact): Artefact[] => candidatesBySort.get(a.sortName) ?? [];

    // Push the artefact filter into the search. A result's `hostArtefacts` is
    // exactly the union, over assigned slots, of the candidate itself and the
    // candidate's declared dependencies. `coveredCount` tracks what the current
    // branch already contributes; `covererCount` tracks how many unassigned slots
    // could still contribute each required artefact. When the filter is empty
    // this whole block is inert, so the unfiltered path (including auto-apply)
    // is unchanged.
    const requiredList = [...new Set(mustInvolve)];
    const hasRequirements = requiredList.length > 0;
    const requiredIndex = new Map<Artefact, number>();
    requiredList.forEach((a, ri) => requiredIndex.set(a, ri));
    const covBuf: number[] = [];
    const coverageIndices = (a: Artefact, cand: Artefact, out: number[]): void => {
        out.length = 0;
        const add = (art: Artefact | undefined): void => {
            if (art === undefined) return;
            const ri = requiredIndex.get(art);
            if (ri !== undefined && !out.includes(ri)) out.push(ri);
        };
        add(cand);
        for (const k of Object.keys(a.dependencies)) add(cand.dependencies[k]);
    };

    const coveredCount = new Array<number>(requiredList.length).fill(0);
    const covererCount = new Array<number>(requiredList.length).fill(0);
    const coverageBySlot = new Map<Artefact, number[]>();
    if (hasRequirements) {
        for (const a of patternArts) {
            const canCover = new Set<number>();
            for (const cand of candidatesOf(a)) {
                coverageIndices(a, cand, covBuf);
                for (const ri of covBuf) canCover.add(ri);
            }
            const indices = [...canCover];
            coverageBySlot.set(a, indices);
            for (const ri of indices) covererCount[ri]++;
        }
        for (let ri = 0; ri < requiredList.length; ri++) {
            // No slot can ever bring this artefact into hostArtefacts.
            if (covererCount[ri] === 0) return [];
        }
    }

    const assignment = new Map<Artefact, Artefact>();
    const used = new Set<Artefact>();

    // A dependent may now be assigned before the artefacts it depends on. When
    // that happens, record where its dependency images must land and check those
    // forward constraints when the dependency slots are assigned. This is what
    // lets scarce, highly constraining sorts (isProd, Triangle, ...) be searched
    // first instead of enumerating a huge prefix of Vertex/Edge assignments.
    interface ForwardConstraint { required: Artefact }
    const constraints = new Map<Artefact, ForwardConstraint[]>();

    // Equality-adjacency graphs are host-invariant during a single match run, so
    // build each once per layer and reuse it instead of rebuilding on every check.
    const areEqualMemo = new Map<string, Map<Artefact, Set<Artefact>>>();
    const hostAreEqual = (a: Artefact, b: Artefact, layerId: string): boolean => {
        if (a === b) return true;
        let adj = areEqualMemo.get(layerId);
        if (!adj) {
            adj = buildEqualityAdjacency(host, layerId);
            areEqualMemo.set(layerId, adj);
        }
        return isEqualityConnected(adj, a, b);
    };

    const matchesHost = (cand: Artefact, required: Artefact, layerId: string): boolean =>
        cand === required || (flexible && hostAreEqual(cand, required, layerId));

    // Sort equations are semantic constraints, so they are checked for every
    // candidate regardless of the flexible-matching option.
    interface EquationEndpoint { pattern: Artefact; path: string[] }
    interface EquationCandidateCheck { endpoints: EquationEndpoint[] }
    const equationChecks = new Map<Artefact, EquationCandidateCheck[]>();
    for (const a of patternArts) {
        const def = sortStore.getSort(a.sortName);
        if (!def || def.equations.length === 0) continue;
        equationChecks.set(a, def.equations.map(equation => ({
            endpoints: equation.paths.map(path => ({ pattern: tryResolveDependencyPath(a, path)!, path }))
        })));
    }

    const hostEndpoint = (cand: Artefact, check: EquationCandidateCheck): Array<Artefact | undefined> =>
        check.endpoints.map(endpoint => tryResolveDependencyPath(cand, endpoint.path));

    const checkSortEquations = (
        a: Artefact,
        cand: Artefact,
        images: Map<Artefact, Artefact>,
        partial = true
    ): boolean => {
        for (const check of equationChecks.get(a) ?? []) {
            const hosts = hostEndpoint(cand, check);
            if (hosts.some(host => host === undefined)) return false;
            const values = check.endpoints.map(endpoint => {
                if (!patternSet.has(endpoint.pattern)) return endpoint.pattern;
                return images.get(endpoint.pattern);
            });
            if (values.some(value => value === undefined)) {
                if (!partial) return false;
                continue;
            }
            for (let i = 1; i < values.length; i++) {
                if (!hostAreEqual(hosts[0]!, values[0]!, cand.layerId)) return false;
                if (!hostAreEqual(hosts[0]!, hosts[i]!, cand.layerId)) return false;
                if (!hostAreEqual(values[0]!, values[i]!, cand.layerId)) return false;
            }
        }
        return true;
    };

    const candidateIsAllowed = (a: Artefact, cand: Artefact): boolean => {
        if (injective && used.has(cand)) return false;
        for (const constraint of constraints.get(a) ?? []) {
            if (!matchesHost(cand, constraint.required, cand.layerId)) return false;
        }
        for (const [k, dep] of Object.entries(a.dependencies)) {
            if (!patternSet.has(dep)) continue;
            const hostDep = cand.dependencies[k];
            if (hostDep === undefined) return false;
            const img = assignment.get(dep);
            if (img !== undefined && !matchesHost(hostDep, img, cand.layerId)) return false;
        }
        return checkSortEquations(a, cand, assignment);
    };

    interface Choice { cand: Artefact; cov: number[] }
    const feasibleChoices = (a: Artefact): Choice[] => {
        const choices: Choice[] = [];
        for (const cand of candidatesOf(a)) {
            if (!candidateIsAllowed(a, cand)) continue;
            let cov: number[] = [];
            if (hasRequirements) {
                coverageIndices(a, cand, covBuf);
                let ok = true;
                for (let ri = 0; ri < requiredList.length; ri++) {
                    // If this slot is the last unassigned coverer of `ri`, the
                    // candidate must cover it now. A different slot being the
                    // sole coverer must not constrain this slot's candidates.
                    if (coveredCount[ri] === 0
                        && covererCount[ri] === 1
                        && coverageBySlot.get(a)?.includes(ri)
                        && !covBuf.includes(ri)) {
                        ok = false;
                        break;
                    }
                }
                if (!ok) continue;
                cov = covBuf.slice();
            }
            choices.push({ cand, cov });
        }
        return choices;
    };

    // Deduplicate as results are found, so the search can stop as soon as the
    // caller's limit is reached without materialising the remaining matches.
    // Keeping the first representative of each equivalence class preserves the
    // order of the unbounded result list.
    const uniqueResults: RuleApplication[] = [];
    const addUniqueResult = (result: RuleApplication): boolean => {
        if (!involvesAll(result)) return false;
        if (!uniqueResults.some(u => applicationsEquivalent(hostAreEqual, patternSet, result, u, flexible))) {
            uniqueResults.push(result);
        }
        return uniqueResults.length >= resultLimit;
    };
    let limitReached = false;

    const checkEqualityConstraints = (): boolean => {
        for (const c of applicableConstraints) {
            const imgs: Artefact[] = [];
            for (const child of c.children) {
                const img = assignment.get(child);
                if (!img) return false;
                imgs.push(img);
            }
            for (let i = 1; i < imgs.length; i++) {
                if (!hostAreEqual(imgs[0], imgs[i], imgs[0].layerId)) {
                    return false;
                }
            }
        }
        for (const [a, cand] of assignment) {
            if (!checkSortEquations(a, cand, assignment, false)) return false;
        }
        return true;
    };

    const backtrack = (): void => {
        if (limitReached) return;

        if (hasRequirements) {
            for (let ri = 0; ri < requiredList.length; ri++) {
                if (coveredCount[ri] === 0 && covererCount[ri] === 0) return;
            }
        }

        // Most-constrained-first: assigning a scarce, highly constraining slot
        // early forces its dependencies and prunes whole branches at once.
        let next: Artefact | null = null;
        let nextChoices: Choice[] = [];
        let bestSize = Infinity;
        let bestScore = -Infinity;
        for (const a of patternArts) {
            if (assignment.has(a)) continue;
            const choices = feasibleChoices(a);
            if (choices.length === 0) return;
            let depCount = 0;
            for (const dep of Object.values(a.dependencies)) if (patternSet.has(dep)) depCount++;
            const score = depCount * 100000 + (sortRank.get(a.sortName) ?? -1);
            if (choices.length < bestSize || (choices.length === bestSize && score > bestScore)) {
                bestSize = choices.length;
                bestScore = score;
                next = a;
                nextChoices = choices;
            }
        }

        if (!next) {
            if (checkEqualityConstraints()) {
                const hostArtefacts = new Set<Artefact>();
                for (const cand of assignment.values()) hostArtefacts.add(cand);
                for (const [a, cand] of assignment) {
                    for (const [k] of Object.entries(a.dependencies)) {
                        const hostDep = cand.dependencies[k];
                        if (hostDep !== undefined) {
                            hostArtefacts.add(hostDep);
                        }
                    }
                }
                if (addUniqueResult({ matchedArtefacts: new Map(assignment), hostArtefacts })) {
                    limitReached = true;
                }
            }
            return;
        }

        const a = next;
        const aCoverage = coverageBySlot.get(a) ?? [];
        // Candidates that are equality-connected for this slot produce duplicate
        // applications (when flexible), and the dedupe collapses them by equality
        // anyway, so in flexible mode explore a single representative per
        // equality class. The coverage kept alongside each representative is
        // part of the dedup key: a candidate that is the only one covering a
        // required artefact must not be discarded as a duplicate.
        const triedCandidates: Artefact[] = [];
        const triedCoverages: number[][] = [];
        for (const { cand, cov } of nextChoices) {
            if (limitReached) break;

            if (flexible) {
                let skip = false;
                for (let ti = 0; ti < triedCandidates.length; ti++) {
                    const tried = triedCandidates[ti];
                    if (!hostAreEqual(tried, cand, cand.layerId)) continue;
                    // Guard against unvalidated equality artefacts: only treat two
                    // candidates as interchangeable when their dependency graphs
                    // agree up to equality as well.
                    const triedDeps = tried.dependencies;
                    const candDeps = cand.dependencies;
                    const triedKeys = Object.keys(triedDeps);
                    if (triedKeys.length === Object.keys(candDeps).length) {
                        let depsEqual = true;
                        for (const k of triedKeys) {
                            const tv = triedDeps[k];
                            const cv = candDeps[k];
                            if (tv === undefined || cv === undefined || !hostAreEqual(tv, cv, cand.layerId)) {
                                depsEqual = false;
                                break;
                            }
                        }
                        // Coverage uses object identity, not provable equality, so
                        // an equal-class representative can miss a required
                        // artefact that this candidate covers. Keep both in that
                        // case; the leaf dedup still collapses equivalent results.
                        if (depsEqual && cov.every(ri => triedCoverages[ti].includes(ri))) {
                            skip = true;
                        }
                    }
                    if (skip) break;
                }
                if (skip) continue;
                triedCandidates.push(cand);
                triedCoverages.push(cov);
            }

            const added: Array<{ dep: Artefact; constraint: ForwardConstraint }> = [];
            for (const [k, dep] of Object.entries(a.dependencies)) {
                if (!patternSet.has(dep) || assignment.has(dep)) continue;
                const constraint: ForwardConstraint = { required: cand.dependencies[k]! };
                let list = constraints.get(dep);
                if (!list) {
                    list = [];
                    constraints.set(dep, list);
                }
                list.push(constraint);
                added.push({ dep, constraint });
            }
            for (const check of equationChecks.get(a) ?? []) {
                const hosts = hostEndpoint(cand, check);
                check.endpoints.forEach((endpoint, index) => {
                    const host = hosts[index];
                    if (!host || !patternSet.has(endpoint.pattern) || assignment.has(endpoint.pattern)) return;
                    const constraint: ForwardConstraint = { required: host };
                    let list = constraints.get(endpoint.pattern);
                    if (!list) {
                        list = [];
                        constraints.set(endpoint.pattern, list);
                    }
                    list.push(constraint);
                    added.push({ dep: endpoint.pattern, constraint });
                });
            }

            assignment.set(a, cand);
            used.add(cand);
            if (hasRequirements) {
                for (const ri of aCoverage) covererCount[ri]--;
                for (const ri of cov) coveredCount[ri]++;
            }
            backtrack();
            if (hasRequirements) {
                for (const ri of cov) coveredCount[ri]--;
                for (const ri of aCoverage) covererCount[ri]++;
            }
            used.delete(cand);
            assignment.delete(a);
            for (const { dep, constraint } of added) {
                const list = constraints.get(dep)!;
                const index = list.indexOf(constraint);
                if (index >= 0) list.splice(index, 1);
                if (list.length === 0) constraints.delete(dep);
            }
            if (limitReached) return;
        }
    };

    backtrack();
    return uniqueResults;
}

function applicationsEquivalent(
    areEqual: (a: Artefact, b: Artefact, layerId: string) => boolean,
    patternSet: Set<Artefact>,
    a: RuleApplication,
    b: RuleApplication,
    flexible: boolean
): boolean {
    for (const p of patternSet) {
        const img1 = a.matchedArtefacts.get(p);
        const img2 = b.matchedArtefacts.get(p);
        if (!img1 || !img2) return false;
        if (flexible ? img1 !== img2 && !areEqual(img1, img2, img1.layerId) : img1 !== img2) return false;
    }
    return true;
}

function validateRuleDrawing(rule: Drawing): void {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be used as a rule.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }
}

function findRootRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: Required<MatchOptions>,
    maxApplications = Infinity
): RuleApplication[] {
    const rootLayers = rule.getAllLayers().filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const rootArts = rule.getArtefacts().filter(a => a.sortName !== "Equality" && a.layerId === root.id);
    return findRuleApplicationsInternal(host, rule.sortStore, sortRankMap(rule.sortStore), rootArts, extractEqualityConstraints(rule), options, maxApplications);
}

export function filterRedundantRuleApplications(rule: Drawing, host: Drawing, applications: RuleApplication[]): RuleApplication[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return applications;
    }
    const ruleRoot = rootLayers[0];
    const effectArts = rule.getArtefacts().filter(a => a.layerId !== ruleRoot.id);
    if (effectArts.length === 0) {
        return applications.length > 0 ? [applications[0]] : [];
    }

    const effectLayers = layers.filter(l => l.parentId !== null);
    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);

    const seenKeys = new Set<string>();
    const filtered: RuleApplication[] = [];

    // Assign a consistent unique identifier to each host artefact object within this call
    const hostIdMap = new WeakMap<Artefact, number>();
    let nextHostId = 0;
    const getHostKey = (art: Artefact) => {
        let id = hostIdMap.get(art);
        if (id === undefined) {
            id = nextHostId++;
            hostIdMap.set(art, id);
        }
        return `H${id}`;
    };

    for (const app of applications) {
        try {
            const memo = new Map<Artefact, string>();
            const resolve = (a: Artefact): string | null => {
                if (a.layerId === ruleRoot.id) {
                    const img = app.matchedArtefacts.get(a);
                    return img ? getHostKey(img) : null;
                }
                const cached = memo.get(a);
                if (cached !== undefined) return cached;

                if (a instanceof EqualityArtefact) {
                    const childKeys: string[] = [];
                    for (const child of a.children) {
                        const ck = resolve(child);
                        if (ck !== null) childKeys.push(ck);
                    }
                    const unique = Array.from(new Set(childKeys));
                    if (unique.length < 2) {
                        memo.set(a, "\u0000SKIP");
                        return null;
                    }
                    unique.sort();
                    const key = `E|${JSON.stringify(a.data)}|[${unique.join(",")}]`;
                    memo.set(a, key);
                    return key;
                }

                const resolvedDeps: string[] = [];
                // Sort dependency keys for deterministic serialization
                const depEntries = Object.entries(a.dependencies).sort((x, y) => x[0].localeCompare(y[0]));
                for (const [k, dep] of depEntries) {
                    const dk = resolve(dep);
                    resolvedDeps.push(`${k}=${dk ?? "?"}`);
                }

                const key = `${a.sortName}|${JSON.stringify(a.data)}|[${resolvedDeps.join(",")}]`;
                memo.set(a, key);
                return key;
            };

            const layerKeys: string[] = [];
            for (const layer of effectLayers) {
                const layerArts = rule.getArtefacts().filter(a => a.layerId === layer.id && a.sortName !== "Equality");
                // The resolved host root target for this layer
                const hostRootId = resolveHostRootId(ruleRoot, layerArts, app.matchedArtefacts, hostRoots);

                const artsInLayer = effectArts.filter(a => a.layerId === layer.id);
                const artKeys: string[] = [];
                for (const a of artsInLayer) {
                    const ak = resolve(a);
                    if (ak !== null && ak !== "\u0000SKIP") {
                        artKeys.push(ak);
                    }
                }
                artKeys.sort();
                layerKeys.push(`L[${hostRootId}]{${artKeys.join(";")}}`);
            }
            layerKeys.sort();
            const effectKey = layerKeys.join("||");

            if (!seenKeys.has(effectKey)) {
                seenKeys.add(effectKey);
                filtered.push(app);
            }
        } catch {
            // If resolution (e.g. resolveHostRootId throwing) fails for this application,
            // treat it as unique so it passes through without being incorrectly hidden.
            filtered.push(app);
        }
    }

    return filtered;
}

export function filterNoProgressRuleApplications(rule: Drawing, host: Drawing, applications: RuleApplication[]): RuleApplication[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return applications;
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length === 0) {
        return applications;
    }

    // The conclusion layer is the unique child of the rule root whose artefacts are
    // re-created in the host root layer when the rule is applied. For first-order rules
    // this is the single child layer; for second-order rules it is the child layer with
    // no children of its own (mirroring applySecondOrderRule).
    const conclusionLayer = childLayers.length === 1
        ? childLayers[0]
        : childLayers.find(child => !layers.some(l => l.parentId === child.id));
    if (!conclusionLayer) {
        return applications;
    }

    const patternArts = rule.getArtefacts()
        .filter(a => a.sortName !== "Equality" && a.layerId === conclusionLayer.id);

    const hostRootLayerIds = host.getAllLayers()
        .filter(l => l.parentId === null)
        .map(l => l.id);
    const hostRootArts = host.getArtefacts().filter(a => hostRootLayerIds.includes(a.layerId));

    const patternSet = new Set<Artefact>(patternArts);

    const conclusionEqualities = rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && a.layerId === conclusionLayer.id);

    const sortRank = sortRankMap(rule.sortStore);

    // Equality-adjacency graphs are host-invariant during a single filter run, so
    // build each once per layer and reuse it instead of rebuilding on every check.
    const areEqualMemo = new Map<string, Map<Artefact, Set<Artefact>>>();
    const hostAreEqual = (a: Artefact, b: Artefact, layerId: string): boolean => {
        if (a === b) return true;
        let adj = areEqualMemo.get(layerId);
        if (!adj) {
            adj = buildEqualityAdjacency(host, layerId);
            areEqualMemo.set(layerId, adj);
        }
        return isEqualityConnected(adj, a, b);
    };

    const filtered: RuleApplication[] = [];
    for (const app of applications) {
        try {
            if (applicationMakesProgress(hostAreEqual, sortRank, ruleRoot, patternArts, patternSet, conclusionEqualities, app, hostRootArts)) {
                filtered.push(app);
            }
        } catch {
            // If determining progress fails for this application, keep it so it is
            // not incorrectly hidden.
            filtered.push(app);
        }
    }
    return filtered;
}

function applicationMakesProgress(
    hostAreEqual: (a: Artefact, b: Artefact, layerId: string) => boolean,
    sortRank: Map<string, number>,
    ruleRoot: Layer,
    patternArts: Artefact[],
    patternSet: Set<Artefact>,
    conclusionEqualities: Artefact[],
    app: RuleApplication,
    hostRootArts: Artefact[]
): boolean {
    const assignment = new Map<Artefact, Artefact>();

    // A conclusion witness assigns every conclusion artefact to a host root artefact
    // whose dependencies agree up to provable equality. The conclusion is already
    // present in the host when such a witness also satisfies every conclusion
    // equality: applying the rule then only re-creates what is already there, so it
    // makes no progress.
    //
    // The equalities are therefore checked at the leaf of the search below, and the
    // search keeps backtracking until it finds a fully satisfying witness. Deciding
    // from whichever witness the search reached first would make the verdict depend
    // on the host's artefact order rather than on the rule and the host.
    const conclusionAlreadyHolds = (): boolean => {
        for (const eq of conclusionEqualities) {
            const resolved: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                let img: Artefact | undefined;
                if (patternSet.has(child)) {
                    img = assignment.get(child);
                } else if (child.layerId === ruleRoot.id) {
                    img = app.matchedArtefacts.get(child);
                }
                if (!img) {
                    return false;
                }
                resolved.push(img);
            }
            const hostRootId = hostRootLayerIdOf(resolved);
            for (let i = 0; i < resolved.length; i++) {
                for (let j = i + 1; j < resolved.length; j++) {
                    if (resolved[i] !== resolved[j] && !hostAreEqual(resolved[i], resolved[j], hostRootId)) {
                        return false;
                    }
                }
            }
        }
        return true;
    };

    const ordered = orderPatternBySort(patternArts, sortRank);

    const backtrack = (i: number): boolean => {
        if (i === ordered.length) {
            return conclusionAlreadyHolds();
        }
        const a = ordered[i];
        for (const cand of hostRootArts) {
            if (cand.sortName !== a.sortName) continue;

            let ok = true;
            for (const [k, dep] of Object.entries(a.dependencies)) {
                const candDep = cand.dependencies[k];
                if (candDep === undefined) {
                    ok = false;
                    break;
                }
                let expected: Artefact | undefined;
                if (patternSet.has(dep)) {
                    expected = assignment.get(dep);
                } else if (dep.layerId === ruleRoot.id) {
                    expected = app.matchedArtefacts.get(dep);
                } else {
                    ok = false;
                    break;
                }
                if (!expected) {
                    ok = false;
                    break;
                }
                if (candDep !== expected && !hostAreEqual(candDep, expected, cand.layerId)) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;

            assignment.set(a, cand);
            if (backtrack(i + 1)) {
                return true;
            }
            assignment.delete(a);
        }
        return false;
    };

    // If no conclusion witness satisfies every conclusion equality, then either some
    // conclusion artefact is missing from the host root layer or the conclusion's
    // equality artefacts would assert something new. Either way the match makes
    // progress.
    return !backtrack(0);
}

function hostRootLayerIdOf(artefacts: Artefact[]): string {
    return artefacts.length > 0 ? artefacts[0].layerId : "root";
}

function cloneDrawing(host: Drawing): { clone: Drawing; origToClone: Map<Artefact, Artefact> } {
    const clone = new Drawing(host.sortStore);
    clone.clear(false);
    const origToClone = new Map<Artefact, Artefact>();

    // Restore layers in parent-before-child order.
    processWhenReady(
        host.getAllLayers(),
        l => l.parentId === null || clone.getLayer(l.parentId) !== undefined,
        l => {
            clone.addLayer(l.id, l.name, l.parentId, l.color, l.colorEnabled, l.visible);
        },
        () => {
            throw new Error("Consistency Check Failed: Could not restore layer hierarchy while cloning drawing.");
        }
    );

    // Restore artefacts in dependency order.
    processWhenReady(
        host.getArtefacts(),
        a => Object.values(a.dependencies).every(dep => origToClone.has(dep)),
        a => {
            if (a.sortName === "Equality") {
                const children = artefactChildren(a)
                    .map(c => origToClone.get(c))
                    .filter((c): c is Artefact => c !== undefined);
                const uniqueChildren = Array.from(new Set(children));
                if (uniqueChildren.length >= 2) {
                    const deps: Record<string, Artefact> = {};
                    uniqueChildren.forEach((c, i) => { deps[`${i}`] = c; });
                    const copy = clone.adoptArtefact(
                        a.id,
                        a.sortName,
                        deps,
                        JSON.parse(JSON.stringify(a.data)),
                        a.layerId
                    );
                    origToClone.set(a, copy);
                }
            } else {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const copy = origToClone.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    copiedDeps[key] = copy;
                }
                const copy = clone.adoptArtefact(a.id, a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), a.layerId);
                origToClone.set(a, copy);
            }
        },
        () => {
            throw new Error("Consistency Check Failed: Could not resolve dependencies while cloning drawing.");
        }
    );

    return { clone, origToClone };
}

export function getFirstOrderStatementChildLayer(drawing: Drawing): Layer | null {
    // A first-order statement has exactly two layers: a root layer and one
    // child layer of that root, with no other layers.
    const layers = drawing.getAllLayers();
    if (layers.length !== 2) {
        return null;
    }
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return null;
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length !== 1) {
        return null;
    }
    return childLayers[0];
}

/**
 * An equality rule is a first-order rule whose child layer holds only equality
 * artefacts: applying it asserts new equalities between host artefacts and
 * creates no other artefact. The child layer must be non-empty, so a rule with
 * an empty conclusion is not an equality rule (applying it would be a no-op).
 */
export function isEqualityRule(rule: Drawing): boolean {
    if (!rule.isRule) {
        return false;
    }
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return false;
    }
    const childLayers = layers.filter(l => l.parentId === rootLayers[0].id);
    if (childLayers.length !== 1) {
        return false;
    }
    const childArts = rule.getArtefacts().filter(a => a.layerId === childLayers[0].id);
    return childArts.length > 0 && childArts.every(a => a.sortName === "Equality");
}

export function computeProved(drawing: Drawing): boolean {
    const child = getFirstOrderStatementChildLayer(drawing);
    if (!child) {
        return false;
    }
    try {
        return drawing.checkLayerProvable(child.id).provable;
    } catch {
        return false;
    }
}

export function filterSolvesGoalRuleApplications(rule: Drawing, host: Drawing, applications: RuleApplication[]): RuleApplication[] {
    // The filter only applies to a drawing consisting of a root layer with a single
    // child layer and no other layers.
    const child = getFirstOrderStatementChildLayer(host);
    if (!child) {
        return applications;
    }

    // The conclusion layer is the unique root child whose artefacts are re-created
    // in the host root when the rule is applied (single child for first-order rules,
    // leaf child for second-order rules; mirrors filterNoProgressRuleApplications).
    const ruleLayers = rule.getAllLayers();
    const ruleRoots = ruleLayers.filter(l => l.parentId === null);
    if (ruleRoots.length !== 1) {
        return applications;
    }
    const ruleRoot = ruleRoots[0];
    const ruleChildren = ruleLayers.filter(l => l.parentId === ruleRoot.id);
    if (ruleChildren.length === 0) {
        return applications;
    }
    const conclusionLayer = ruleChildren.length === 1
        ? ruleChildren[0]
        : ruleChildren.find(c => !ruleLayers.some(l => l.parentId === c.id));
    if (!conclusionLayer) {
        return applications;
    }

    const filtered: RuleApplication[] = [];
    for (const app of applications) {
        try {
            const { clone, origToClone } = cloneDrawing(host);
            const remapped = new Map<Artefact, Artefact>();
            for (const [patternArt, hostArt] of app.matchedArtefacts) {
                remapped.set(patternArt, origToClone.get(hostArt) ?? hostArt);
            }
            const simulated: RuleApplication = {
                matchedArtefacts: remapped,
                hostArtefacts: new Set<Artefact>()
            };
            applyRuleConclusion(rule, clone, simulated, conclusionLayer);
            if (clone.checkLayerProvable(child.id).provable) {
                filtered.push(app);
            }
        } catch {
            // If goal-solvability cannot be determined for this application, keep it
            // so it is not incorrectly hidden.
            filtered.push(app);
        }
    }
    return filtered;
}

export interface MatchOptions {
    /**
     * When true (default), two different artefacts of the rule cannot be
     * matched to the same host artefact. When false, distinct pattern
     * artefacts may be matched to the very same host artefact.
     */
    injective?: boolean;
    /**
     * When true, the match is allowed to be bigger than the rule root layer:
     * dependencies of a candidate may be provably equal to (rather than
     * identical with) the already-matched images, and applications whose
     * images are provably equal are collapsed. Default false.
     */
    flexible?: boolean;
    /**
     * Host artefacts every returned application must involve, i.e. that must
     * be one of its matched images or a dependency of one. Object identity is
     * used, not provable equality. Default: no restriction.
     */
    mustInvolve?: readonly Artefact[];
}

function normalizeMatchOptions(options: MatchOptions = {}): Required<MatchOptions> {
    return {
        injective: options.injective ?? true,
        flexible: options.flexible ?? false,
        mustInvolve: options.mustInvolve ?? []
    };
}

export function findRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: MatchOptions = {},
    maxApplications = Infinity
): RuleApplication[] {
    validateRuleDrawing(rule);

    return findRootRuleApplications(rule, host, normalizeMatchOptions(options), maxApplications);
}

export function findFirstOrderRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: MatchOptions = {},
    maxApplications = Infinity
): RuleApplication[] {
    validateRuleDrawing(rule);

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length !== 1) {
        return [];
    }

    return findRootRuleApplications(rule, host, normalizeMatchOptions(options), maxApplications);
}

export function findSecondOrderRuleApplications(
    rule: Drawing,
    host: Drawing,
    options: MatchOptions = {},
    maxApplications = Infinity
): RuleApplication[] {
    validateRuleDrawing(rule);

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length < 2) {
        return [];
    }

    return findRootRuleApplications(rule, host, normalizeMatchOptions(options), maxApplications);
}

function resolveHostRootId(
    ruleRoot: Layer,
    ruleArts: Artefact[],
    match: Map<Artefact, Artefact>,
    hostRoots: Layer[]
): string {
    const anchorLayerIds = new Set<string>();
    for (const a of ruleArts) {
        for (const dep of Object.values(a.dependencies)) {
            if (dep.layerId === ruleRoot.id && match.has(dep)) {
                anchorLayerIds.add(match.get(dep)!.layerId);
            }
        }
    }
    if (anchorLayerIds.size === 0) {
        return hostRoots[0].id;
    } else if (anchorLayerIds.size === 1) {
        return Array.from(anchorLayerIds)[0];
    } else {
        throw new Error("Consistency Check Failed: Matched artefacts span multiple root layers; cannot determine target layer.");
    }
}

function artefactChildren(art: Artefact): Artefact[] {
    return art instanceof EqualityArtefact
        ? art.children
        : Object.values(art.dependencies);
}

// Build the undirected equality-connexity graph over a list of artefacts,
// restricted to equality artefacts living in ancestor layers of `layerId`.
function buildEqualityAdjacencyFor(
    artefacts: readonly Artefact[],
    allowedAncestors: Set<string>
): Map<Artefact, Set<Artefact>> {
    const adj = new Map<Artefact, Set<Artefact>>();
    for (const art of artefacts) {
        if (art.sortName === "Equality" && allowedAncestors.has(art.layerId)) {
            const children = artefactChildren(art);
            for (let i = 0; i < children.length; i++) {
                for (let j = i + 1; j < children.length; j++) {
                    const c1 = children[i];
                    const c2 = children[j];
                    if (!adj.has(c1)) adj.set(c1, new Set());
                    if (!adj.has(c2)) adj.set(c2, new Set());
                    adj.get(c1)!.add(c2);
                    adj.get(c2)!.add(c1);
                }
            }
        }
    }
    return adj;
}

function isEqualityConnected(adj: Map<Artefact, Set<Artefact>>, a: Artefact, b: Artefact): boolean {
    if (a === b) return true;
    if (!adj.has(a)) return false;

    const visited = new Set<Artefact>();
    const queue: Artefact[] = [a];
    visited.add(a);

    while (queue.length > 0) {
        const current = queue.shift()!;
        if (current === b) return true;
        const neighbors = adj.get(current);
        if (neighbors) {
            for (const neighbor of neighbors) {
                if (!visited.has(neighbor)) {
                    visited.add(neighbor);
                    queue.push(neighbor);
                }
            }
        }
    }

    return false;
}

function buildEqualityAdjacency(host: Drawing, layerId: string): Map<Artefact, Set<Artefact>> {
    return buildEqualityAdjacencyFor(host.getArtefacts(), host.getAncestors(layerId));
}

export function applyRuleConclusion(rule: Drawing, host: Drawing, application: RuleApplication, childLayer: Layer): { artefacts: Artefact[]; created: Map<Artefact, Artefact> } {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];

    const childArts = rule.getArtefacts()
        .filter(a => a.layerId === childLayer.id && a.sortName !== "Equality");

    const match = application.matchedArtefacts;

    // Build label substitution map: rule root artefact label -> host artefact label
    const labelMap = new Map<string, string>();
    for (const [ruleArt, hostArt] of match) {
        const rl = typeof ruleArt.data.label === "string" ? ruleArt.data.label : "";
        const hl = typeof hostArt.data.label === "string" ? hostArt.data.label : "";
        if (rl) labelMap.set(rl, hl);
    }

    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const substituteLabel = (label: string): string => {
        if (labelMap.size === 0 || !label.includes("$")) return label;
        const sorted = [...labelMap.keys()].sort((a, b) => b.length - a.length);
        const pattern = sorted.map(k => `\\$${escapeRegExp(k)}`).join("|");
        return label.replace(new RegExp(pattern, "g"), m => labelMap.get(m.slice(1)) ?? m);
    };

    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);
    if (hostRoots.length === 0) {
        throw new Error("Consistency Check Failed: Host drawing has no root layer to add artefacts to.");
    }

    const hostRootId = resolveHostRootId(ruleRoot, childArts, match, hostRoots);

    const created = new Map<Artefact, Artefact>();
    const result: Artefact[] = [];

    processWhenReady(
        childArts,
        a => Object.values(a.dependencies).every(dep =>
            (dep.layerId === ruleRoot.id && match.has(dep)) ||
            (dep.layerId === childLayer.id && created.has(dep))
        ),
        a => {
            const newDeps: Record<string, Artefact> = {};
            for (const [key, dep] of Object.entries(a.dependencies)) {
                if (dep.layerId === ruleRoot.id) {
                    const img = match.get(dep);
                    if (!img) {
                        throw new Error(`Consistency Check Failed: No match found for rule artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    newDeps[key] = img;
                } else {
                    const copy = created.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for rule artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    newDeps[key] = copy;
                }
            }

            const copiedData = JSON.parse(JSON.stringify(a.data));
            if (typeof copiedData.label === "string") {
                copiedData.label = substituteLabel(copiedData.label);
            }
            // Equalities that justify the conclusion's sort equations may be
            // created later in this pass; validate once they are all in place.
            const newArt = host.newArtefact(a.sortName, newDeps, copiedData, hostRootId, false);
            created.set(a, newArt);
            result.push(newArt);
        },
        remaining => {
            const unresolved = remaining[0];
            const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
            throw new Error(`Consistency Check Failed: Cannot resolve dependencies when applying rule (artefact '${label}').`);
        }
    );

    // Re-create the rule's child-layer equalities in the host drawing (without validation)
    const childEqualities = rule.getArtefacts()
        .filter(a => a.sortName === "Equality" && a.layerId === childLayer.id);

    for (const eq of childEqualities) {
        const resolvedChildren: Artefact[] = [];
        for (const child of artefactChildren(eq)) {
            if (child.layerId === ruleRoot.id) {
                const img = match.get(child);
                if (!img) {
                    throw new Error(`Consistency Check Failed: No match found for rule equality child '${child.data.label || child.sortName}'.`);
                }
                resolvedChildren.push(img);
            } else {
                const copy = created.get(child);
                if (!copy) {
                    throw new Error(`Consistency Check Failed: No copy created for rule equality child '${child.data.label || child.sortName}'.`);
                }
                resolvedChildren.push(copy);
            }
        }

        const uniqueChildren = Array.from(new Set(resolvedChildren));
        if (uniqueChildren.length >= 2) {
            const eqData = JSON.parse(JSON.stringify(eq.data));
            if (typeof eqData.label === "string") {
                eqData.label = substituteLabel(eqData.label);
            }
            const newEq = host.addEqualityArtefactUnchecked(uniqueChildren, hostRootId, eqData);
            created.set(eq, newEq);
            result.push(newEq);
        }
    }

    host.validateDrawingEquations();
    return { artefacts: result, created };
}

export function applyFirstOrderRule(rule: Drawing, host: Drawing, application: RuleApplication): { artefacts: Artefact[]; created: Map<Artefact, Artefact> } {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be applied.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a first-order rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a first-order rule requires the rule's root layer to have exactly one child layer.");
    }
    const childLayer = childLayers[0];

    return applyRuleConclusion(rule, host, application, childLayer);
}

export interface DerivedRule {
    name: string;
    drawing: Drawing;
    created?: Map<Artefact, Artefact>;
}

export interface SecondOrderRuleNames {
    hostName: string;
    ruleName: string;
}

export interface SecondOrderRuleApplicationResult {
    hostArtefacts: Artefact[];
    hostCreated: Map<Artefact, Artefact>;
    derivedRules: DerivedRule[];
}

export function applySecondOrderRule(rule: Drawing, host: Drawing, application: RuleApplication, names?: SecondOrderRuleNames): SecondOrderRuleApplicationResult {
    if (!rule.isRule) {
        throw new Error("Consistency Check Failed: Drawing is not marked as a rule; a drawing must be explicitly marked as a rule before it can be applied.");
    }
    const ruleStructure = rule.checkRuleConditions();
    if (!ruleStructure.isRule) {
        throw new Error(`Consistency Check Failed: Drawing marked as a rule does not satisfy rule conditions: ${ruleStructure.reason}`);
    }

    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Applying a second-order rule requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length < 2) {
        throw new Error("Consistency Check Failed: Applying a second-order rule requires the rule's root layer to have at least two child layers.");
    }

    // The conclusion is the unique child of the root layer that has no children of its own
    const conclusion = childLayers.find(child => {
        const childrenOfChild = layers.filter(l => l.parentId === child.id);
        return childrenOfChild.length === 0;
    });
    if (!conclusion) {
        throw new Error("Consistency Check Failed: A second-order rule requires exactly one child layer of the root layer without children.");
    }

    // The premise layers are the other depth-2 child layers; each has at most one child layer (rule condition 4)
    const premiseLayers = childLayers.filter(child => child !== conclusion);

    // Step 1: apply the rule as if it were first-order, ignoring the other child layers of depth 2
    const { artefacts: hostArtefacts, created } = applyRuleConclusion(rule, host, application, conclusion);
    // The conclusion is merged into the host root; it must NOT be carried over
    // into the derived drawings created for each premise layer.
    const conclusionCreated = new Set<Artefact>(hostArtefacts);

    // Step 2: for each other child layer A with child layer B, create a new drawing
    const match = application.matchedArtefacts;
    const hostRoots = host.getAllLayers().filter(l => l.parentId === null);
    if (hostRoots.length === 0) {
        throw new Error("Consistency Check Failed: Host drawing has no root layer to add artefacts to.");
    }

    const derivedRules: DerivedRule[] = [];

    for (const premise of premiseLayers) {
        const premiseArts = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName !== "Equality");

        const hostRootId = resolveHostRootId(ruleRoot, premiseArts, match, hostRoots);

        const derived = new Drawing(rule.sortStore);
        const derivedRootId = "root";

        // Copy the host root layer's artefacts into the derived drawing (standalone snapshot)
        const origToCopy = new Map<Artefact, Artefact>();
        const hostRootArts = host.getArtefacts()
            .filter(a => a.layerId === hostRootId && a.sortName !== "Equality" && !conclusionCreated.has(a));

        processWhenReady(
            hostRootArts,
            a => Object.values(a.dependencies).every(dep =>
                dep.layerId !== hostRootId || origToCopy.has(dep)
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    const copy = origToCopy.get(dep);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for host root artefact '${dep.data.label || dep.sortName}'.`);
                    }
                    copiedDeps[key] = copy;
                }
                // Validate after all equalities of this drawing are instantiated.
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            () => {
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when copying host root artefacts for derived rule '${premise.name}'.`);
            }
        );

        const hostRootEqualities = host.getArtefacts()
            .filter(a => a.layerId === hostRootId && a.sortName === "Equality" && !conclusionCreated.has(a));
        for (const eq of hostRootEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        // Instantiate the premise layer A's artefacts in the derived root layer
        const aCreated = new Map<Artefact, Artefact>();
        processWhenReady(
            premiseArts,
            a => Object.values(a.dependencies).every(dep =>
                (dep.layerId === ruleRoot.id && match.has(dep) && origToCopy.has(match.get(dep)!)) ||
                (dep.layerId === premise.id && aCreated.has(dep))
            ),
            a => {
                const newDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (dep.layerId === ruleRoot.id) {
                        const img = match.get(dep);
                        const copy = img ? origToCopy.get(img) : undefined;
                        if (!img || !copy) {
                            throw new Error(`Consistency Check Failed: No copy found for matched rule artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    } else {
                        const copy = aCreated.get(dep);
                        if (!copy) {
                            throw new Error(`Consistency Check Failed: No copy created for premise artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    }
                }
                const newArt = derived.newArtefact(a.sortName, newDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                aCreated.set(a, newArt);
            },
            remaining => {
                const unresolved = remaining[0];
                const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when instantiating premise layer '${premise.name}' (artefact '${label}').`);
            }
        );

        const premiseEqualities = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName === "Equality");
        for (const eq of premiseEqualities) {
            const resolvedChildren: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                if (child.layerId === ruleRoot.id) {
                    const img = match.get(child);
                    const copy = img ? origToCopy.get(img) : undefined;
                    if (!img || !copy) {
                        throw new Error(`Consistency Check Failed: No copy found for matched rule equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                } else {
                    const copy = aCreated.get(child);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for premise equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                }
            }
            const uniqueChildren = Array.from(new Set(resolvedChildren));
            if (uniqueChildren.length >= 2) {
                const newEq = derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
                aCreated.set(eq, newEq);
            }
        }

        // The child layer B of the premise layer A (at most one, by rule condition 4)
        const childOfPremise = rule.getAllLayers().filter(l => l.parentId === premise.id)[0];
        if (!childOfPremise) {
            throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' has no child layer.`);
        }

        derived.addLayer(childOfPremise.id, "Goal", derivedRootId, childOfPremise.color, childOfPremise.colorEnabled);

        // Copy the child layer B's artefacts, adapted to this parent
        const bArts = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName !== "Equality");
        const bCreated = new Map<Artefact, Artefact>();
        processWhenReady(
            bArts,
            a => Object.values(a.dependencies).every(dep =>
                (dep.layerId === ruleRoot.id && match.has(dep) && origToCopy.has(match.get(dep)!)) ||
                (dep.layerId === premise.id && aCreated.has(dep)) ||
                (dep.layerId === childOfPremise.id && bCreated.has(dep))
            ),
            a => {
                const newDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (dep.layerId === ruleRoot.id) {
                        const img = match.get(dep);
                        const copy = img ? origToCopy.get(img) : undefined;
                        if (!img || !copy) {
                            throw new Error(`Consistency Check Failed: No copy found for matched rule artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    } else if (dep.layerId === premise.id) {
                        const copy = aCreated.get(dep);
                        if (!copy) {
                            throw new Error(`Consistency Check Failed: No copy created for premise artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    } else {
                        const copy = bCreated.get(dep);
                        if (!copy) {
                            throw new Error(`Consistency Check Failed: No copy created for child layer artefact '${dep.data.label || dep.sortName}'.`);
                        }
                        newDeps[key] = copy;
                    }
                }
                const newArt = derived.newArtefact(a.sortName, newDeps, JSON.parse(JSON.stringify(a.data)), childOfPremise.id, false);
                bCreated.set(a, newArt);
            },
            remaining => {
                const unresolved = remaining[0];
                const label = unresolved ? (unresolved.data.label || unresolved.sortName) : "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve dependencies when copying child layer '${childOfPremise.name}' (artefact '${label}').`);
            }
        );

        const childEqualities = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName === "Equality");
        for (const eq of childEqualities) {
            const resolvedChildren: Artefact[] = [];
            for (const child of artefactChildren(eq)) {
                if (child.layerId === ruleRoot.id) {
                    const img = match.get(child);
                    const copy = img ? origToCopy.get(img) : undefined;
                    if (!img || !copy) {
                        throw new Error(`Consistency Check Failed: No copy found for matched rule equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                } else if (child.layerId === premise.id) {
                    const copy = aCreated.get(child);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for premise equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                } else {
                    const copy = bCreated.get(child);
                    if (!copy) {
                        throw new Error(`Consistency Check Failed: No copy created for child layer equality child '${child.data.label || child.sortName}'.`);
                    }
                    resolvedChildren.push(copy);
                }
            }
            const uniqueChildren = Array.from(new Set(resolvedChildren));
            if (uniqueChildren.length >= 2) {
                const newEq = derived.addEqualityArtefactUnchecked(uniqueChildren, childOfPremise.id, JSON.parse(JSON.stringify(eq.data)));
                bCreated.set(eq, newEq);
            }
        }

        // Every equality is in place; check the sort equations of the whole
        // derived drawing, including artefacts created before their justifying
        // equalities above.
        derived.validateDrawingEquations();

        const derivedName = names
            ? `${names.hostName} > ${names.ruleName} > ${premise.name}`
            : premise.name;
        const derivedCreated = new Map<Artefact, Artefact>([...aCreated, ...bCreated]);
        derivedRules.push({ name: derivedName, drawing: derived, created: derivedCreated });
    }

    return { hostArtefacts, hostCreated: created, derivedRules };
}

export interface ReverseRule {
    premiseName: string;
    drawing: Drawing;
}

/**
 * Display/export name of a rule applied through a premise's reverse rule,
 * generated on demand for a reversible second-order rule (see
 * `generateFirstOrderReverseRules`). Shared by the UI (virtual rule-application
 * entries), Rocq export (the synthesized admitted axiom per premise) and
 * proof-trace replay (reconstructing the same virtual name), so it must stay
 * deterministic given only the base rule's saved name and premise name.
 */
export function reverseRuleEntryName(ruleName: string, premiseName: string): string {
    return `${ruleName} > ${premiseName} (reverse)`;
}

/**
 * Sorts occurring outside the conclusion layer of a reversible second-order
 * rule, i.e. everything the rule needs before it can be applied. Returns null
 * when the drawing does not have the second-order rule shape (one root, at
 * least two child layers, one childless conclusion layer).
 */
export function reversibleNonConclusionSortNames(rule: Drawing): Set<string> | null {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return null;
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    if (childLayers.length < 2) {
        return null;
    }
    const conclusionLayers = childLayers.filter(child =>
        !layers.some(layer => layer.parentId === child.id)
    );
    if (conclusionLayers.length !== 1) {
        return null;
    }
    const conclusion = conclusionLayers[0];
    const sorts = new Set<string>();
    for (const artefact of rule.getArtefacts()) {
        if (artefact.layerId !== conclusion.id) {
            sorts.add(artefact.sortName);
        }
    }
    return sorts;
}

/**
 * Names of the premise layers a reversible second-order rule would generate a
 * reverse rule for, read directly off the layer structure. Cheap: unlike
 * `generateFirstOrderReverseRules`, it never copies artefacts, so it is safe
 * to call on every keystroke of the rule-name filter.
 */
export function reversiblePremiseLayerNames(rule: Drawing): string[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        return [];
    }
    const root = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === root.id);
    const conclusion = childLayers.find(child => layers.filter(l => l.parentId === child.id).length === 0);
    if (!conclusion) {
        return [];
    }
    return childLayers.filter(child => child !== conclusion).map(child => child.name);
}

export function generateFirstOrderReverseRules(rule: Drawing): ReverseRule[] {
    const layers = rule.getAllLayers();
    const rootLayers = layers.filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error("Consistency Check Failed: Generating reverse rules requires the rule to have exactly one root layer.");
    }
    const ruleRoot = rootLayers[0];
    const childLayers = layers.filter(l => l.parentId === ruleRoot.id);
    if (childLayers.length < 2) {
        throw new Error("Consistency Check Failed: Generating reverse rules requires the rule to be second-order (at least two child layers of root).");
    }

    const conclusion = childLayers.find(child => {
        return layers.filter(l => l.parentId === child.id).length === 0;
    });
    if (!conclusion) {
        throw new Error("Consistency Check Failed: Second-order rule must have exactly one child layer of the root without children.");
    }

    const premiseLayers = childLayers.filter(child => child !== conclusion);
    const results: ReverseRule[] = [];

    for (const premise of premiseLayers) {
        const childOfPremise = layers.filter(l => l.parentId === premise.id)[0];
        if (!childOfPremise) {
            throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' has no child layer.`);
        }

        const derived = new Drawing(rule.sortStore);
        const derivedRootId = "root";
        const origToCopy = new Map<Artefact, Artefact>();

        const rootArts = rule.getArtefacts()
            .filter(a => a.layerId === ruleRoot.id && a.sortName !== "Equality");
        processWhenReady(
            rootArts,
            a => Object.values(a.dependencies).every(dep =>
                dep.layerId === ruleRoot.id && origToCopy.has(dep)
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                // Equalities are added after the artefacts; validate at the end.
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve root artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const rootEqualities = rule.getArtefacts()
            .filter(a => a.layerId === ruleRoot.id && a.sortName === "Equality");
        for (const eq of rootEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        const conclusionArts = rule.getArtefacts()
            .filter(a => a.layerId === conclusion.id && a.sortName !== "Equality");
        processWhenReady(
            conclusionArts,
            a => Object.values(a.dependencies).every(dep =>
                ((dep.layerId === ruleRoot.id || dep.layerId === conclusion.id) && origToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve conclusion artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const conclusionEqualities = rule.getArtefacts()
            .filter(a => a.layerId === conclusion.id && a.sortName === "Equality");
        for (const eq of conclusionEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        const premiseArts = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName !== "Equality");
        processWhenReady(
            premiseArts,
            a => Object.values(a.dependencies).every(dep =>
                ((dep.layerId === ruleRoot.id || dep.layerId === premise.id) && origToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    copiedDeps[key] = origToCopy.get(dep)!;
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), derivedRootId, false);
                origToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve premise artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const premiseEqualities = rule.getArtefacts()
            .filter(a => a.layerId === premise.id && a.sortName === "Equality");
        for (const eq of premiseEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => origToCopy.get(c))
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, derivedRootId, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        derived.addLayer(childOfPremise.id, childOfPremise.name, derivedRootId, childOfPremise.color, childOfPremise.colorEnabled);

        const goalArts = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName !== "Equality");
        const goalToCopy = new Map<Artefact, Artefact>();
        processWhenReady(
            goalArts,
            a => Object.values(a.dependencies).every(dep =>
                (origToCopy.has(dep)) ||
                (dep.layerId === childOfPremise.id && goalToCopy.has(dep))
            ),
            a => {
                const copiedDeps: Record<string, Artefact> = {};
                for (const [key, dep] of Object.entries(a.dependencies)) {
                    if (origToCopy.has(dep)) {
                        copiedDeps[key] = origToCopy.get(dep)!;
                    } else {
                        copiedDeps[key] = goalToCopy.get(dep)!;
                    }
                }
                const copy = derived.newArtefact(a.sortName, copiedDeps, JSON.parse(JSON.stringify(a.data)), childOfPremise.id, false);
                goalToCopy.set(a, copy);
            },
            remaining => {
                const label = remaining[0]?.data.label || remaining[0]?.sortName || "unknown";
                throw new Error(`Consistency Check Failed: Cannot resolve goal artefact '${label}' when building reverse rule for premise '${premise.name}'.`);
            }
        );

        const goalEqualities = rule.getArtefacts()
            .filter(a => a.layerId === childOfPremise.id && a.sortName === "Equality");
        for (const eq of goalEqualities) {
            const mappedChildren = artefactChildren(eq)
                .map(c => {
                    if (origToCopy.has(c)) return origToCopy.get(c);
                    if (goalToCopy.has(c)) return goalToCopy.get(c);
                    return undefined;
                })
                .filter((c): c is Artefact => c !== undefined);
            const uniqueChildren = Array.from(new Set(mappedChildren));
            if (uniqueChildren.length >= 2) {
                derived.addEqualityArtefactUnchecked(uniqueChildren, childOfPremise.id, JSON.parse(JSON.stringify(eq.data)));
            }
        }

        // All artefacts and equalities are now present: verify sort equations
        // that depend on equalities created after their artefacts.
        derived.validateDrawingEquations();
        derived.setIsRule(true);
        results.push({ premiseName: premise.name, drawing: derived });
    }

    return results;
}
