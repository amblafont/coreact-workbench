import { generateFirstOrderReverseRules, reverseRuleEntryName } from "./index.svelte.ts";
import type { Artefact, Drawing, DrawingStore, Layer, SortDefinition, SortStore } from "./index.svelte.ts";
import { isChainPath, flattenChainPath, type ChainPath } from "./core/chainPaths";
import {
    PathUnifier,
    collectEquationClasses,
    type DependencyPath
} from "./core/pathEquations";

export interface RocqDrawingRef {
    name: string;
    drawing: Drawing;
}

const ROCQ_KEYWORDS: ReadonlySet<string> = new Set([
    "Match", "End", "match", "end", "let", "in", "fun", "forall", "exists",
    "if", "then", "else", "Prop", "Set", "Type", "Record", "Inductive",
    "CoInductive", "Definition", "Example", "Theorem", "Lemma", "Corollary",
    "Proposition", "Fixpoint", "CoFixpoint", "Class", "Instance", "Structure",
    "Module", "Section", "Context", "Variable", "Variables", "Hypothesis",
    "Hypotheses", "Axiom", "Parameter", "Parameters", "Arguments", "Notation",
    "Infix", "Generalizable", "Implicit", "Admitted", "Obligation", "Proof",
    "eq", "and", "or", "not", "iff", "True", "False", "nat", "bool", "O", "S",
    "true", "false", "pair", "ex", "sig", "id"
]);

export function sanitizeIdent(raw: string): string {
    let s = raw.replace(/[^A-Za-z0-9_']/g, "_");
    if (!s) {
        s = "x";
    }
    if (/^[0-9_]/.test(s)) {
        s = `x${s}`;
    }
    if (ROCQ_KEYWORDS.has(s)) {
        s = `x${s}`;
    }
    return s;
}

export function findSharedStructurePrefix(sortNames: string[]): string {
    const nonEquality = sortNames.filter(n => n !== "Equality");
    if (nonEquality.length === 0) return "";
    let commonPrefix: string | null = null;
    for (const name of nonEquality) {
        const dotIndex = name.indexOf(".");
        if (dotIndex === -1) {
            return "";
        }
        const prefix = name.slice(0, dotIndex + 1);
        if (commonPrefix === null) {
            commonPrefix = prefix;
        } else if (commonPrefix !== prefix) {
            return "";
        }
    }
    return commonPrefix ?? "";
}

export function rocqSortIdent(sortName: string, sharedPrefix: string = ""): string {
    let name = sortName;
    if (sharedPrefix && name.startsWith(sharedPrefix)) {
        name = name.slice(sharedPrefix.length);
    }
    return sanitizeIdent(name);
}

export function ruleParamBaseName(drawingName: string): string {
    return `${sanitizeIdent(drawingName || "Drawing")}_rule`;
}

export class NameRegistry {
    private readonly used: Set<string>;

    constructor(initial: Iterable<string> = []) {
        this.used = new Set(initial);
    }

    has(name: string): boolean {
        return this.used.has(name);
    }

    reserve(name: string): void {
        this.used.add(name);
    }

    unique(base: string): string {
        let candidate = base;
        let index = 2;
        while (this.used.has(candidate)) {
            candidate = `${base}_${index}`;
            index++;
        }
        this.used.add(candidate);
        return candidate;
    }
}

export const SIGMA_DEFINITION = `(* This alias is a workaround of a rocq bug that makes 
  ltac:(subst_all_in ..) fail *)
  Definition Sigma {A : Type}(B : A -> Type) := sigT B.`;

export const SIGMA_NOTATION = `Notation "'Σ' x .. y , p" :=
  (Sigma (fun x => .. (Sigma (fun y => p)) ..))
  (at level 200, x binder, y binder, right associativity).`;

export const TUPLE_NOTATION = `(* (a, b, c) : Σ (a : A)(b : B), C a b *)
Notation "( x , .. , y , p )" :=
  (existT _ x .. (existT _ y p) ..).`;

export const SUBST_ALL_TACTIC = `Ltac subst_all1 :=
  repeat (match goal with 
     | e : ?x = ?y |- _ => 
        (* if e is a reflexive equality we use UIP *)
        ( (subst x; pose (x := y)) ||
         (
            let h := fresh in 
            assert (h := UIP e); subst e)
        );
     (* This cbn simplifies x (sometimes pose adds some explicit casting)
         and also transport along e (which are now transport along eq_refl)
          *)
         cbn in * 
    end). `;

export const SUBST_ALL_LTAC2 = `Ltac2 subst_all () := ltac1:(subst_all1).`;

// Deprecated: generated proofs should use `intros_sigma_named`.
// Kept only for legacy scripts; it may be removed once every caller has migrated.
export const INTROS_SIGMA_TACTIC = `(* Deprecated: use intros_sigma_named instead. *)
Ltac2 intros_sigma () := repeat (intros; subst_all ()).`;

export const SUBST_ALL_IN_TACTIC = `Tactic Notation "subst_all_in"  uconstr(B)  :=
  subst_all1;  exact B.`;

export const DESTRUCT_SIGMA_TACTIC = `Ltac2 generate_name (l : Std.intro_pattern):ident :=
  match l with
  | Std.IntroNaming (Std.IntroIdentifier x) => x
  | Std.IntroAction Std.IntroWildcard => Fresh.in_goal @equal
  | _ => 
  (* raise an error *)
  Control.throw_invalid_argument  "destruct_sigma: unsupported pattern"
  end.

(* We use ltac2 because in ltac1 it is not be possible 
to destructure the list of identifiers. destruct_sigma substitutes the equalities *)

Ltac2 rec destruct_sigma_tac (t : constr) (l : Std.intro_pattern list) :=
  match l with
  | [] => ()
  | [xi] =>
      let x := generate_name xi in
      assert ($x := $t); subst_all ()
  | xi :: q =>
      let x := generate_name xi in
      let h := Fresh.in_goal @destruct in
      edestruct $t as [$x $h];
      subst_all ();
      (* try because if h was an equality, subst_all already removed it *)
      try (destruct_sigma_tac (Control.hyp h) q;      
        clear $h)
  end.

Ltac2 Notation "destruct_sigma"
    t(thunk(open_constr)) "as" l(list1(intropattern)) :=
  Control.unshelve (fun () => destruct_sigma_tac (t ()) l). `;

export const INTROS_SIGMA_NAMED_TACTIC = `Ltac2 rec intros_sigma_named_tac (l : Std.intro_pattern list) :=
  match l with
  | [] => ()
  | xi :: q =>
      (* '_' gets a fresh name, which subst_all is expected to remove *)
      let x := generate_name xi in
      intro $x;
      subst_all ();
      intros_sigma_named_tac q
  end.

Ltac2 Notation "intros_sigma_named" l(list0(intropattern)) :=
  intros_sigma_named_tac l. `;

function getSort(sortStore: SortStore, name: string): SortDefinition {
    const def = sortStore.getSort(name);
    if (!def) {
        throw new Error(`Consistency Check Failed: Sort '${name}' is not defined.`);
    }
    return def;
}

/**
 * Render the type of a dependency artefact. Generalized variables stand for
 * the artefacts that occur as arguments of nested sorts; `Set Implicit
 * Arguments` lets callers pass only the direct dependency artefacts.
 */
function sortHeaderType(sortStore: SortStore, def: SortDefinition): string {
    const deps = Object.entries(def.dependencies);
    if (deps.length === 0) {
        return "Type";
    }

    const unifier = new PathUnifier();
    collectEquationClasses(sortStore, def, [], unifier);

    const variableTypes = new Map<string, { sortName: string; representative: DependencyPath }>();
    const registerVariable = (path: DependencyPath, sortName: string): void => {
        const root = unifier.find(path);
        if (!variableTypes.has(root)) {
            variableTypes.set(root, { sortName, representative: JSON.parse(root) as DependencyPath });
        }
    };
    const variableName = new Map<string, string>();
    const usedNames = new Set<string>();

    const resolveName = (path: DependencyPath): string => {
        const root = unifier.find(path);
        let name = variableName.get(root);
        if (!name) {
            const entry = variableTypes.get(root);
            if (!entry) {
                throw new Error(`Consistency Check Failed: No Rocq variable for dependency path '${path.join(".")}'.`);
            }
            const base = sanitizeIdent(entry.representative.join("_"));
            name = base;
            let index = 2;
            while (usedNames.has(name)) {
                name = `${base}_${index}`;
                index++;
            }
            usedNames.add(name);
            variableName.set(root, name);
        }
        return name;
    };

    const collectVariables = (sortName: string, prefix: DependencyPath): void => {
        const current = getSort(sortStore, sortName);
        for (const [depKey, depSortName] of Object.entries(current.dependencies)) {
            const path = [...prefix, depKey];
            collectVariables(depSortName, path);
            registerVariable(path, depSortName);
        }
    };

    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    const dependencyType = (sortName: string, prefix: DependencyPath): string => {
        const current = getSort(sortStore, sortName);
        const args = Object.keys(current.dependencies).map(depKey => resolveName([...prefix, depKey]));
        const ident = rocqSortIdent(sortName, sharedPrefix);
        return args.length === 0 ? ident : `${ident} ${args.join(" ")}`;
    };

    for (const [depKey, depSortName] of deps) {
        collectVariables(depSortName, [depKey]);
    }

    // Declare generalized artefacts before the types that mention them.
    const binders: string[] = [];
    for (const [root, entry] of variableTypes) {
        const type = dependencyType(entry.sortName, entry.representative);
        binders.push(`\`(${resolveName(JSON.parse(root) as DependencyPath)} : ${type})`);
    }

    const arrows = deps.map(([depKey, depSortName]) => dependencyType(depSortName, [depKey])).
        concat("Type").join(" -> ");
    if (binders.length === 0) {
        return arrows;
    }
    return `forall ${binders.join(" ")}, ${arrows}`;
}

export interface FieldItem {
    name: string;
    type: string;
    deps: string[];
}

export interface DrawingModel {
    name: string;
    layerById: Map<string, Layer>;
    artefactById: Map<string, Artefact>;
    layerOrder: Layer[];
    ancestors: Map<string, string[]>;
    recordNames: Map<string, string>;
    fieldNames: Map<string, string>;
}

export function buildDrawingModel(
    drawing: Drawing,
    name: string,
    registry: NameRegistry,
    sharedPrefix: string = ""
): DrawingModel {
    const layers = drawing.getAllLayers();
    const artefacts = drawing.getArtefacts();
    const layerById = new Map(layers.map(layer => [layer.id, layer] as const));
    const artefactById = new Map(artefacts.map(art => [art.id, art] as const));

    const layerOrder: Layer[] = [];
    const visited = new Set<string>();
    const visit = (layerId: string): void => {
        if (visited.has(layerId)) {
            return;
        }
        const layer = layerById.get(layerId);
        if (!layer) {
            return;
        }
        if (layer.parentId !== null && layerById.has(layer.parentId) && !visited.has(layer.parentId)) {
            visit(layer.parentId);
        }
        visited.add(layerId);
        layerOrder.push(layer);
    };
    for (const layer of layers) {
        visit(layer.id);
    }

    const ancestors = new Map<string, string[]>();
    for (const layer of layers) {
        const chain: string[] = [];
        let current: string | null = layer.id;
        while (current !== null && layerById.has(current)) {
            chain.push(current);
            current = layerById.get(current)!.parentId;
        }
        ancestors.set(layer.id, chain);
    }

    const recordNames = new Map<string, string>();
    for (const layer of layers) {
        const baseName = sanitizeIdent(layer.name || layer.id);
        recordNames.set(layer.id, registry.unique(baseName));
    }

    const fieldNames = new Map<string, string>();
    for (const art of artefacts) {
        const baseName = typeof art.data.label === "string" && art.data.label
            ? sanitizeIdent(art.data.label)
            : rocqSortIdent(art.sortName, sharedPrefix);
        fieldNames.set(art.id, registry.unique(baseName));
    }

    return { name, layerById, artefactById, layerOrder, ancestors, recordNames, fieldNames };
}

function refFrom(model: DrawingModel, fromLayerId: string, artefactId: string): string {
    const art = model.artefactById.get(artefactId);
    if (!art) {
        throw new Error(`Consistency Check Failed: Artefact '${artefactId}' does not exist in drawing '${model.name}'.`);
    }
    const fieldName = model.fieldNames.get(artefactId);
    if (!fieldName) {
        throw new Error(`Consistency Check Failed: No field assigned for artefact '${artefactId}' in drawing '${model.name}'.`);
    }
    if (art.layerId !== fromLayerId) {
        const chain = model.ancestors.get(fromLayerId) ?? [];
        if (!chain.includes(art.layerId)) {
            const layerName = model.layerById.get(fromLayerId)?.name ?? fromLayerId;
            throw new Error(
                `Consistency Check Failed: Artefact '${labelOf(art)}' (in layer '${model.layerById.get(art.layerId)?.name ?? art.layerId}') is not in layer '${layerName}' or any of its lower ancestor layers.`
            );
        }
    }
    return fieldName;
}

function labelOf(art: Artefact, sharedPrefix: string = ""): string {
    return typeof art.data.label === "string" && art.data.label
        ? art.data.label
        : rocqSortIdent(art.sortName, sharedPrefix);
}

function stringDepEntries(dependencies: Record<string, Artefact>): Array<[string, string]> {
    return Object.entries(dependencies)
        .filter((entry): entry is [string, Artefact] => !!entry[1])
        .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
        .map(([key, art]) => [key, art.id] as [string, string]);
}

export function renderChainPathRocq(model: DrawingModel, sortStore: SortStore, fromLayerId: string, path: ChainPath): string {
    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    const sortId = rocqSortIdent(path.sortName, sharedPrefix);
    const flat = flattenChainPath(path);
    const renderElement = (el: Artefact): string => {
        const elRef = refFrom(model, fromLayerId, el.id);
        if (el.sortName === path.chainMeta.contentSortName) {
            return `(${sortId}_step ${elRef})`;
        }
        return elRef;
    };
    if (flat.length === 1) {
        return renderElement(flat[0]);
    }
    let term = renderElement(flat[flat.length - 1]);
    for (let i = flat.length - 2; i >= 0; i--) {
        term = `(${sortId}_concat ${renderElement(flat[i])} ${term})`;
    }
    return term;
}

function fieldType(model: DrawingModel, sortStore: SortStore, art: Artefact): string {
    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    const def = getSort(sortStore, art.sortName);
    const depRefs: string[] = [];
    for (const [depKey, depSortName] of Object.entries(def.dependencies)) {
        const depValue = art.dependencies[depKey];
        if (!depValue) {
            throw new Error(
                `Consistency Check Failed: Missing artefact dependency '${depKey}' for artefact '${labelOf(art, sharedPrefix)}' (sort '${art.sortName}').`
            );
        }
        const depSortDef = sortStore.getSort(depSortName);
        if (isChainPath(depValue) && depSortDef?.chain) {
            depRefs.push(renderChainPathRocq(model, sortStore, art.layerId, depValue));
        } else {
            depRefs.push(refFrom(model, art.layerId, depValue.id));
        }
    }
    const ident = rocqSortIdent(art.sortName, sharedPrefix);
    return depRefs.length === 0 ? ident : `${ident} ${depRefs.join(" ")}`;
}

function equalityFieldName(model: DrawingModel, art: Artefact, sharedPrefix: string = ""): string {
    const label = art.data.label;
    if (typeof label === "string" && label) {
        return `eq_${sanitizeIdent(label)}`;
    }
    const childIds = stringDepEntries(art.dependencies).map(([, value]) => value);
    const childLabels = childIds
        .map(id => model.artefactById.get(id))
        .filter((child): child is Artefact => !!child)
        .map(child => labelOf(child, sharedPrefix))
        .map(sanitizeIdent);
    return childLabels.length > 0 ? `eq_${childLabels.join("_")}` : "eq_x";
}

function equalityConjunctCount(art: Artefact): number {
    const childIds = stringDepEntries(art.dependencies);
    if (childIds.length < 2) {
        throw new Error("Consistency Check Failed: A degenerate equality artefact (fewer than 2 children) cannot be exported.");
    }
    return childIds.length - 1;
}

function equalityConjunctType(model: DrawingModel, art: Artefact, index: number): string {
    const childIds = stringDepEntries(art.dependencies).map(([, value]) => value);
    if (childIds.length < 2) {
        throw new Error("Consistency Check Failed: A degenerate equality artefact (fewer than 2 children) cannot be exported.");
    }
    const refs = childIds.map(id => refFrom(model, art.layerId, id));
    return `${refs[index]} = ${refs[index + 1]}`;
}

export interface ProofFieldNames {
    equalityFieldNames: Map<string, string[]>;
}

export function computeProofFieldNames(
    drawing: Drawing,
    model: DrawingModel,
    registry: NameRegistry,
    sharedPrefix: string = ""
): ProofFieldNames {
    const equalityFieldNames = new Map<string, string[]>();
    for (const layer of model.layerOrder) {
        const layerArtefacts = drawing.getArtefacts().filter(art => art.layerId === layer.id);
        for (const art of layerArtefacts) {
            if (art.sortName !== "Equality") {
                continue;
            }
            const base = equalityFieldName(model, art, sharedPrefix);
            const names: string[] = [];
            for (let i = 0; i < equalityConjunctCount(art); i++) {
                names.push(registry.unique(base));
            }
            equalityFieldNames.set(art.id, names);
        }
    }

    return { equalityFieldNames };
}

// ---------------------------------------------------------------------------
// Sigma-based rule types
// ---------------------------------------------------------------------------

export interface LayerElement extends FieldItem {
    kind: "artefact" | "equation";
    /**
     * The sort whose group this element is emitted in. For an `artefact` that
     * is its own sort; for an `equation` it is the sort of its latest-ranked
     * child, so the equality follows the artefacts it constrains.
     */
    groupSort: string;
    artefactId?: string;
    eqIndex?: number;
}

/**
 * Reject an ordering in which an element's same-layer dependencies are not all
 * emitted before it, which would bind a type mentioning a name that is not yet
 * in scope.
 */
function assertDependenciesPrecede(items: FieldItem[]): void {
    const seen = new Set<string>();
    for (const item of items) {
        const missing = item.deps.filter(dep => !seen.has(dep));
        if (missing.length > 0) {
            throw new Error(
                `Consistency Check Failed: Sort groups do not order layer dependencies; '${item.name}' depends on ${missing.join(", ")}, which is emitted later. Every sort must be declared after the sorts it depends on.`
            );
        }
        seen.add(item.name);
    }
}

/**
 * Group a layer's elements by sort declaration order, emitting each sort's
 * artefacts before the equalities over them. Order inside a group is the
 * incoming order, i.e. the drawing's artefact order.
 *
 * `sortOrder` must be dependency-respecting (see `SortStore.getSortNames()`),
 * which is what makes the result a valid topological order: a sort's same-layer
 * dependencies are always sorts declared before it, and an equality is grouped
 * after the latest of its children. `SortStore.newSort` enforces that invariant
 * by refusing to declare a sort before its dependencies, so the grouping is
 * sound by construction and `assertDependenciesPrecede` only exists to turn a
 * violation into a clear error rather than a binder list Rocq cannot parse.
 */
export function orderLayerElements(elements: LayerElement[], sortOrder: string[]): LayerElement[] {
    const rank = new Map(sortOrder.map((sortName, index) => [sortName, index] as const));
    const fallbackRank = sortOrder.length;
    const buckets = new Map<number, LayerElement[]>();
    for (const el of elements) {
        const key = (rank.get(el.groupSort) ?? fallbackRank) * 2 + (el.kind === "equation" ? 1 : 0);
        const bucket = buckets.get(key);
        if (bucket) {
            bucket.push(el);
        } else {
            buckets.set(key, [el]);
        }
    }
    const ordered: LayerElement[] = [];
    for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
        ordered.push(...buckets.get(key)!);
    }
    assertDependenciesPrecede(ordered);
    return ordered;
}

export function buildLayerElements(
    drawing: Drawing,
    sortStore: SortStore,
    model: DrawingModel,
    proofNames: ProofFieldNames,
    layerId: string,
    sortOrder: string[]
): LayerElement[] {
    const rank = new Map(sortOrder.map((sortName, index) => [sortName, index] as const));
    const items: LayerElement[] = [];
    const layerArtefacts = drawing.getArtefacts().filter(art => art.layerId === layerId);

    for (const art of layerArtefacts) {
        if (art.sortName === "Equality") {
            const names = proofNames.equalityFieldNames.get(art.id);
            if (!names || names.length === 0) {
                throw new Error(`Consistency Check Failed: No field names computed for equality artefact '${labelOf(art)}'.`);
            }
            const childIds = stringDepEntries(art.dependencies).map(([, value]) => value);
            const depFieldNames = childIds
                .filter(id => model.artefactById.get(id)?.layerId === layerId)
                .map(id => model.fieldNames.get(id))
                .filter((name): name is string => !!name);
            let groupSort = art.sortName;
            let groupRank = rank.get(groupSort) ?? -1;
            for (const id of childIds) {
                const childSort = model.artefactById.get(id)?.sortName;
                const childRank = childSort ? (rank.get(childSort) ?? -1) : -1;
                if (childSort && childRank > groupRank) {
                    groupSort = childSort;
                    groupRank = childRank;
                }
            }
            names.forEach((name, index) => {
                items.push({ name, type: equalityConjunctType(model, art, index), deps: depFieldNames, kind: "equation", groupSort, artefactId: art.id, eqIndex: index });
            });
        } else {
            const fieldName = model.fieldNames.get(art.id);
            if (!fieldName) {
                throw new Error(`Consistency Check Failed: No field assigned for artefact '${labelOf(art)}'.`);
            }
            const depFieldNames: string[] = [];
            const def = getSort(sortStore, art.sortName);
            for (const [depKey] of Object.entries(def.dependencies)) {
                const depValue = art.dependencies[depKey];
                if (!depValue) {
                    continue;
                }
                if (isChainPath(depValue)) {
                    for (const el of depValue.elements) {
                        const depArt = model.artefactById.get(el.id);
                        if (depArt && depArt.layerId === layerId) {
                            const depFieldName = model.fieldNames.get(el.id);
                            if (depFieldName && !depFieldNames.includes(depFieldName)) {
                                depFieldNames.push(depFieldName);
                            }
                        }
                    }
                } else {
                    const depArt = model.artefactById.get(depValue.id);
                    if (depArt && depArt.layerId === layerId) {
                        const depFieldName = model.fieldNames.get(depValue.id);
                        if (depFieldName) {
                            depFieldNames.push(depFieldName);
                        }
                    }
                }
            }
            items.push({ name: fieldName, type: fieldType(model, sortStore, art), deps: depFieldNames, kind: "artefact", groupSort: art.sortName, artefactId: art.id });
        }
    }

    return orderLayerElements(items, sortOrder);
}

function binderGroups(elements: LayerElement[]): Array<{ names: string[]; type: string }> {
    const groups: Array<{ names: string[]; type: string }> = [];
    for (const el of elements) {
        const last = groups[groups.length - 1];
        if (last && last.type === el.type) {
            last.names.push(el.name);
        } else {
            groups.push({ names: [el.name], type: el.type });
        }
    }
    return groups;
}

function renderGroups(groups: Array<{ names: string[]; type: string }>): string {
    return groups.map(g => `(${g.names.join(" ")} : ${g.type})`).join("");
}

function nextEquationRun(elements: LayerElement[]): number {
    for (let i = 0; i < elements.length; i++) {
        if (elements[i].kind === "equation") {
            let end = i;
            while (end < elements.length && elements[end].kind === "equation") {
                end++;
            }
            return end;
        }
    }
    return -1;
}

export function renderForallChain(elements: LayerElement[], rest: string): string {
    if (elements.length === 0) {
        return rest;
    }
    const runEnd = nextEquationRun(elements);
    if (runEnd === -1) {
        return `forall ${renderGroups(binderGroups(elements))}, ${rest}`;
    }
    const prefix = elements.slice(0, runEnd);
    const remainder = elements.slice(runEnd);
    const wrappedRest = remainder.length === 0 ? rest : renderForallChain(remainder, rest);
    return `forall ${renderGroups(binderGroups(prefix))}, ltac:(subst_all_in (${wrappedRest}))`;
}

export function renderSigma(elements: LayerElement[]): string {
    if (elements.length === 0) {
        return "True";
    }
    if (elements.length === 1) {
        return elements[0].type;
    }
    const binders = elements.slice(0, -1);
    const body = elements[elements.length - 1].type;
    const runEnd = nextEquationRun(binders);
    if (runEnd === -1) {
        return `Σ ${renderGroups(binderGroups(binders))}, ${body}`;
    }
    const prefix = binders.slice(0, runEnd);
    const remainder = elements.slice(runEnd);
    const wrappedRest = renderSigma(remainder);
    return `Σ ${renderGroups(binderGroups(prefix))}, ltac:(subst_all_in (${wrappedRest}))`;
}

export function renderExactTerm(elements: LayerElement[], witnessFor: (el: LayerElement) => string): string {
    if (elements.length === 0) {
        return "I";
    }
    if (elements.length === 1) {
        return witnessFor(elements[0]);
    }
    return `(${elements.map(witnessFor).join(", ")})`;
}

export interface PremiseInfo {
    premiseElements: LayerElement[];
    childElements: LayerElement[];
}

export interface RuleTypeInfo {
    paramName: string | null;
    type: string;
    model: DrawingModel;
    proofNames: ProofFieldNames;
    rootElements: LayerElement[];
    conclusionElements: LayerElement[];
    rootLayerId: string;
    conclusionLayerId: string | null;
    premiseLayers: PremiseInfo[];
}

export interface RuleTypeOptions {
    reserveParam: boolean;
    includePremises: boolean;
}

export function ruleTypeInfo(
    drawing: Drawing,
    name: string,
    sortStore: SortStore,
    registry: NameRegistry,
    options: RuleTypeOptions
): RuleTypeInfo {
    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    const model = buildDrawingModel(drawing, name, registry, sharedPrefix);
    const proofNames = computeProofFieldNames(drawing, model, registry, sharedPrefix);
    const sortOrder = sortStore.getSortNames();

    const rootLayers = drawing.getAllLayers().filter(l => l.parentId === null);
    if (rootLayers.length !== 1) {
        throw new Error(`Consistency Check Failed: Rule drawing '${name}' must have exactly one root layer.`);
    }
    const root = rootLayers[0];
    const rootElements = buildLayerElements(drawing, sortStore, model, proofNames, root.id, sortOrder);

    const rootChildren = drawing.getAllLayers().filter(l => l.parentId === root.id);
    const conclusion = rootChildren.find(child => {
        const childrenOfChild = drawing.getAllLayers().filter(l => l.parentId === child.id);
        return childrenOfChild.length === 0;
    });

    let paramName: string | null = null;
    if (options.reserveParam) {
        paramName = registry.unique(ruleParamBaseName(name));
    }

    if (!conclusion) {
        if (options.includePremises) {
            throw new Error(`Consistency Check Failed: Rule drawing '${name}' has no conclusion layer.`);
        }
        return {
            paramName,
            type: renderForallChain(rootElements, "True"),
            model,
            proofNames,
            rootElements,
            conclusionElements: [],
            rootLayerId: root.id,
            conclusionLayerId: null,
            premiseLayers: []
        };
    }

    const conclusionElements = buildLayerElements(drawing, sortStore, model, proofNames, conclusion.id, sortOrder);
    const conclusionStr = renderSigma(conclusionElements);

    let type: string;
    let premiseLayers: PremiseInfo[] = [];
    if (options.includePremises) {
        const premises = rootChildren
            .filter(child => child !== conclusion)
            .map(premise => {
                const childOfPremise = drawing.getAllLayers().find(l => l.parentId === premise.id);
                if (!childOfPremise) {
                    throw new Error(`Consistency Check Failed: Premise layer '${premise.name}' in rule drawing '${name}' has no child layer.`);
                }
                return {
                    premiseElements: buildLayerElements(drawing, sortStore, model, proofNames, premise.id, sortOrder),
                    childElements: buildLayerElements(drawing, sortStore, model, proofNames, childOfPremise.id, sortOrder)
                };
            });
        premiseLayers = premises;
        if (premises.length === 0) {
            type = renderForallChain(rootElements, conclusionStr);
        } else {
            const premiseStrs = premises.map(p => {
                const childStr = renderSigma(p.childElements);
                return `(${renderForallChain(p.premiseElements, childStr)})`;
            });
            type = renderForallChain(rootElements, `${premiseStrs.join(" -> ")} -> ${conclusionStr}`);
        }
    } else {
        type = renderForallChain(rootElements, conclusionStr);
    }

    return {
        paramName,
        type,
        model,
        proofNames,
        rootElements,
        conclusionElements,
        rootLayerId: root.id,
        conclusionLayerId: conclusion.id,
        premiseLayers
    };
}

export function newExportRegistry(sortStore: SortStore): NameRegistry {
    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    const registry = new NameRegistry();
    for (const sortName of sortStore.getSortNames()) {
        registry.reserve(rocqSortIdent(sortName, sharedPrefix));
    }
    registry.reserve("Equality");
    return registry;
}

export function exportDrawingsToRocq(
    drawings: Array<{ name: string; drawing: Drawing }>,
    sortStore: SortStore,
    drawingStore?: DrawingStore
): string {
    if (drawings.length === 0) {
        throw new Error("Consistency Check Failed: No drawings selected for export.");
    }

    const lines: string[] = [];
    lines.push("Require Import Ltac2.Ltac2.");
    lines.push("From Ltac2 Require Import Ltac1CompatNotations.");
    lines.push("Generalizable All Variables.");
    lines.push("Set Implicit Arguments.");
    lines.push("");
    lines.push("Axiom UIP : forall A, forall (x : A) (p : x = x), p = eq_refl.");
    lines.push("");
    lines.push(SIGMA_DEFINITION);
    lines.push("");
    lines.push(SIGMA_NOTATION);
    lines.push("");
    lines.push(TUPLE_NOTATION);
    lines.push("");
    lines.push(SUBST_ALL_TACTIC);
    lines.push("");
    lines.push(SUBST_ALL_LTAC2);
    lines.push("");
    lines.push(INTROS_SIGMA_TACTIC);
    lines.push("");
    lines.push(SUBST_ALL_IN_TACTIC);
    lines.push("");
    lines.push(DESTRUCT_SIGMA_TACTIC);
    lines.push("");
    lines.push(INTROS_SIGMA_NAMED_TACTIC);
    lines.push("");
    lines.push("");

    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    for (const sortName of sortStore.getSortNames()) {
        const def = getSort(sortStore, sortName);
        if (def.chain) {
            const sortId = rocqSortIdent(def.name, sharedPrefix);
            const contentId = rocqSortIdent(def.chain.contentSortName, sharedPrefix);
            const extremalId = rocqSortIdent(def.chain.extremalSortName, sharedPrefix);
            lines.push(`Inductive ${sortId} : ${extremalId} -> ${extremalId} -> Type :=`);
            lines.push(`| ${sortId}_step : forall (x y : ${extremalId}), ${contentId} x y -> ${sortId} x y`);
            lines.push(`| ${sortId}_cons : forall (x y z : ${extremalId}), ${contentId} x y -> ${sortId} y z -> ${sortId} x z.`);
            lines.push("");
            lines.push(`Fixpoint ${sortId}_concat {x y z : ${extremalId}} (p1 : ${sortId} x y) : ${sortId} y z -> ${sortId} x z :=`);
            lines.push(`  match p1 in ${sortId} a b return ${sortId} b z -> ${sortId} a z with`);
            lines.push(`  | ${sortId}_step e => fun p2 => ${sortId}_cons e p2`);
            lines.push(`  | ${sortId}_cons e p1' => fun p2 => ${sortId}_cons e (${sortId}_concat p1' p2)`);
            lines.push(`  end.`);
        } else {
            lines.push(`Parameter ${rocqSortIdent(def.name, sharedPrefix)} : ${sortHeaderType(sortStore, def)}.`);
        }
    }

    const rules = drawings.filter(ref => ref.drawing.isRule);
    if (rules.length > 0) {
        lines.push("");
    }
    for (const ref of rules) {
        const proof = ref.drawing.rocqProof;
        if (proof && proof.trim()) {
            lines.push(proof.trim());
        } else {
            const registry = newExportRegistry(sortStore);
            const info = ruleTypeInfo(ref.drawing, ref.name, sortStore, registry, { reserveParam: true, includePremises: true });
            if (!info.paramName) {
                throw new Error(`Consistency Check Failed: Rule drawing '${ref.name}' has no rule parameter.`);
            }
            lines.push(`Parameter ${info.paramName} : ${info.type}.`);
        }

        // A reversible rule's reverse rules are new axioms in their own
        // right (see `generateFirstOrderReverseRules`), not something derived
        // from the rule's own parameter above, so they get their own
        // admitted Parameter whenever the rule they were generated from is
        // exported, whether or not a recorded proof actually applies one.
        if (ref.drawing.isReversible) {
            for (const result of generateFirstOrderReverseRules(ref.drawing)) {
                const reverseName = reverseRuleEntryName(ref.name, result.premiseName);
                const reverseRegistry = newExportRegistry(sortStore);
                const reverseInfo = ruleTypeInfo(result.drawing, reverseName, sortStore, reverseRegistry, {
                    reserveParam: true,
                    includePremises: true
                });
                if (!reverseInfo.paramName) {
                    throw new Error(`Consistency Check Failed: Reverse rule '${reverseName}' has no rule parameter.`);
                }
                lines.push(`Parameter ${reverseInfo.paramName} : ${reverseInfo.type}.`);
            }
        }
    }

    // Virtual remapped rule instances are not stored as drawings, so a proof
    // that applies one needs its own admitted parameter unless the selected
    // drawings already provide it under another name.
    if (drawingStore) {
        const emitted = new Set(drawings.map(ref => ref.name));
        for (const structure of drawingStore.getStructures()) {
            let instances;
            try {
                instances = drawingStore.getStructureRuleInstances(structure.name, sortStore);
            } catch {
                continue;
            }
            for (const ref of instances.values()) {
                if (!ref.substructure || emitted.has(ref.name)) continue;
                let ruleDrawing: Drawing | undefined;
                try {
                    ruleDrawing = drawingStore.instantiateRule(ref, sortStore);
                } catch {
                    continue;
                }
                if (!ruleDrawing?.isRule) continue;
                emitted.add(ref.name);
                const registry = newExportRegistry(sortStore);
                const info = ruleTypeInfo(ruleDrawing, ref.name, sortStore, registry, {
                    reserveParam: true,
                    includePremises: true
                });
                if (!info.paramName) {
                    throw new Error(`Consistency Check Failed: Rule drawing '${ref.name}' has no rule parameter.`);
                }
                lines.push(`Parameter ${info.paramName} : ${info.type}.`);
                if (ruleDrawing.isReversible) {
                    for (const result of generateFirstOrderReverseRules(ruleDrawing)) {
                        const reverseName = reverseRuleEntryName(ref.name, result.premiseName);
                        const reverseRegistry = newExportRegistry(sortStore);
                        const reverseInfo = ruleTypeInfo(result.drawing, reverseName, sortStore, reverseRegistry, {
                            reserveParam: true,
                            includePremises: true
                        });
                        if (!reverseInfo.paramName) {
                            throw new Error(`Consistency Check Failed: Reverse rule '${reverseName}' has no rule parameter.`);
                        }
                        lines.push(`Parameter ${reverseInfo.paramName} : ${reverseInfo.type}.`);
                    }
                }
            }
        }
    }

    return lines.join("\n") + "\n";
}

export interface DrawingExportNames {
    moduleName: string;
    ruleParam: string | null;
    recordNames: Map<string, string>;
    fieldNames: Map<string, string>;
    equalityFieldNames: Map<string, string[]>;
    model: DrawingModel;
}

export interface FieldNameSnapshot {
    fieldNames: Map<string, string>;
    equalityFieldNames: Map<string, string[]>;
}

export interface FieldRename {
    from: string;
    to: string;
}

export function fieldNameSnapshot(names: DrawingExportNames): FieldNameSnapshot {
    return {
        fieldNames: new Map(names.fieldNames),
        equalityFieldNames: new Map(
            [...names.equalityFieldNames].map(([id, fieldNames]) => [id, [...fieldNames]])
        )
    };
}

/**
 * Plan the `rename` lines that move the proof's binders from the names in
 * `before` to the names in `after`. Every field name is a binder the script
 * already holds, so a rename is only legal once its target is free. A merge
 * additionally leaves the removed artefact's binder in the script even though
 * it is gone from the export registry, hence the initial move aside. Batched
 * label edits can form cycles, which are broken with a temporary name.
 */
export function planFieldRenames(
    before: FieldNameSnapshot,
    after: FieldNameSnapshot,
    removedId?: string
): FieldRename[] {
    const occupied = new Set<string>(before.fieldNames.values());
    for (const names of before.equalityFieldNames.values()) {
        for (const name of names) {
            occupied.add(name);
        }
    }

    const pending: FieldRename[] = [];
    for (const [id, to] of after.fieldNames) {
        const from = before.fieldNames.get(id);
        if (from && from !== to) {
            pending.push({ from, to });
        }
    }

    const renames: FieldRename[] = [];
    const removedName = removedId ? before.fieldNames.get(removedId) : undefined;
    if (removedName && pending.some(rename => rename.to === removedName)) {
        const aside = new NameRegistry(occupied).unique("Hmerged");
        renames.push({ from: removedName, to: aside });
        occupied.delete(removedName);
        occupied.add(aside);
    }

    while (pending.length > 0) {
        const freeIndex = pending.findIndex(rename => !occupied.has(rename.to));
        if (freeIndex !== -1) {
            const [rename] = pending.splice(freeIndex, 1);
            renames.push(rename);
            occupied.delete(rename.from);
            occupied.add(rename.to);
            continue;
        }

        // Every target is occupied by another binder that is itself moving, so
        // the pending renames contain a cycle. Move one source aside to free its
        // name, then continue with the remaining acyclic renames.
        const cycleIndex = pending.findIndex(rename =>
            occupied.has(rename.from) &&
            pending.some(other => other !== rename && other.to === rename.from)
        );
        if (cycleIndex === -1) {
            break;
        }
        const rename = pending[cycleIndex];
        const aside = new NameRegistry(occupied).unique("Hrenamed");
        renames.push({ from: rename.from, to: aside });
        occupied.delete(rename.from);
        occupied.add(aside);
        rename.from = aside;
    }

    return renames;
}

export function drawingExportNames(drawing: Drawing, name: string, sortStore: SortStore): DrawingExportNames {
    const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
    const registry = new NameRegistry();

    for (const sortName of sortStore.getSortNames()) {
        registry.reserve(rocqSortIdent(sortName, sharedPrefix));
    }
    registry.reserve("Equality");
    if (drawing.isRule) {
        registry.reserve("rule");
    }

    const moduleName = registry.unique(sanitizeIdent(name || "Drawing"));
    const model = buildDrawingModel(drawing, name, registry, sharedPrefix);
    const proofNames = computeProofFieldNames(drawing, model, registry, sharedPrefix);
    let ruleParam: string | null = null;
    if (drawing.isRule) {
        ruleParam = registry.unique(ruleParamBaseName(name));
    }

    return {
        moduleName,
        ruleParam,
        recordNames: model.recordNames,
        fieldNames: model.fieldNames,
        equalityFieldNames: proofNames.equalityFieldNames,
        model
    };
}
