/**
 * A serializable record of the moves that produced a Rocq proof script.
 *
 * The trace is stored on the rule drawing that owns the recorded script. It
 * stores identifiers and the minimal inputs of every recording step, not
 * drawing snapshots: replay rebuilds the proof state from the archive (the
 * rule is the start-of-recording snapshot) and re-applies each move.
 */
export const PROOF_TRACE_VERSION = 2;

/** A derived premise drawing created by a second-order rule application. */
export interface DerivedDrawingTraceStep {
    /** Name used for the derived premise drawing. */
    name: string;
    /** Map from rule artefact id to the id created in this drawing. */
    created?: Record<string, string>;
}

/** A rule application, including the match it was applied with. */
export interface RuleApplyTraceStep {
    kind: "ruleApply";
    hostActiveName: string;
    ruleName: string;
    /**
     * Set when this step applied the reverse rule generated on demand from
     * this premise of `ruleName` (a reversible second-order rule), instead of
     * `ruleName` itself. Replay regenerates the same reverse rule via
     * `generateFirstOrderReverseRules(ruleName's drawing)` and reapplies it.
     */
    reversePremiseName?: string;
    /** Map from rule artefact id to matched host artefact id, or list of ids for chain paths. */
    matched: Record<string, string | string[]>;
    /** Map from rule artefact id to newly created host artefact id. */
    created: Record<string, string>;
    /**
     * Derived premise drawings, in order. Empty for first-order rules, so a
     * non-empty array identifies a second-order application.
     */
    derived: DerivedDrawingTraceStep[];
}

/** An artefact duplication. */
export interface DuplicateTraceStep {
    kind: "duplicate";
    hostActiveName: string;
    originalId: string;
    createdId: string;
    dependencies: Record<string, string | string[]>;
    data: Record<string, unknown>;
    layerId: string;
}

/** A merge of two artefacts on a recorded layer. */
export interface MergeTraceStep {
    kind: "merge";
    hostActiveName: string;
    firstId: string;
    secondId: string;
}

export type TraceDataValue = string | number | boolean | [number, number];

/**
 * Artefact data edits made between two proof-affecting trace steps. Changes are
 * batched per host: the last write to a field wins. `null` removes the field.
 */
export interface DataChangeTraceStep {
    kind: "dataChange";
    hostActiveName: string;
    /** artefact id -> field -> new value */
    changes: Record<string, Record<string, TraceDataValue | null>>;
}

/** A successful proof of a recorded statement's conclusion layer. */
export interface ProveTraceStep {
    kind: "prove";
    hostActiveName: string;
    /** Map from conclusion artefact id to matched host artefact id or chain element ids. */
    match: Record<string, string | string[]> | null;
}

export type ProofTraceStep =
    | RuleApplyTraceStep
    | DuplicateTraceStep
    | MergeTraceStep
    | DataChangeTraceStep
    | ProveTraceStep;

export interface ProofTrace {
    version: typeof PROOF_TRACE_VERSION;
    /** Name of the drawing the recording started on. */
    drawingName: string;
    usedRuleNames: string[];
    steps: ProofTraceStep[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(item => typeof item === "string");
}

function isStringMap(value: unknown): value is Record<string, string> {
    return isRecord(value) && Object.values(value).every(item => typeof item === "string");
}

function isStringOrStringArrayMap(value: unknown): value is Record<string, string | string[]> {
    return isRecord(value) && Object.values(value).every(item => typeof item === "string" || isStringArray(item));
}

function isDerivedDrawingTraceArray(value: unknown): value is DerivedDrawingTraceStep[] {
    return Array.isArray(value) && value.every(item =>
        isRecord(item) &&
        typeof item.name === "string" &&
        (item.created === undefined || isStringMap(item.created))
    );
}

function isPairArray(value: unknown): value is Array<[string, string]> {
    return Array.isArray(value) && value.every(pair =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string"
    );
}

const UNSAFE_DATA_FIELDS = new Set(["__proto__", "prototype", "constructor"]);

export function isSafeDataField(field: string): boolean {
    return field.length > 0 && !UNSAFE_DATA_FIELDS.has(field);
}

export function isTraceDataValue(value: unknown): value is TraceDataValue | null {
    if (value === null || typeof value === "string" || typeof value === "boolean") {
        return true;
    }
    if (typeof value === "number") {
        return Number.isFinite(value);
    }
    return Array.isArray(value) &&
        value.length === 2 &&
        value.every(item => typeof item === "number" && Number.isFinite(item));
}

function isDataChangeMap(
    value: unknown
): value is Record<string, Record<string, TraceDataValue | null>> {
    return isRecord(value) && Object.entries(value).every(([artefactId, fields]) =>
        artefactId.length > 0 &&
        isRecord(fields) &&
        Object.entries(fields).every(([field, fieldValue]) =>
            isSafeDataField(field) && isTraceDataValue(fieldValue)
        )
    );
}

/**
 * Accept both the current map form and the older array-of-pairs form, so
 * traces exported before the format changed still load.
 */
function normalizeMatch(
    value: unknown,
    allowNull: boolean
): { ok: true; value: Record<string, string | string[]> | null } | { ok: false } {
    if (value === null && allowNull) {
        return { ok: true, value: null };
    }
    if (isStringOrStringArrayMap(value)) {
        return { ok: true, value: { ...value } };
    }
    if (isPairArray(value)) {
        const record: Record<string, string | string[]> = Object.create(null);
        for (const [key, item] of value) {
            record[key] = item;
        }
        return { ok: true, value: record };
    }
    return { ok: false };
}

function isProofTraceStep(value: unknown): value is ProofTraceStep {
    if (!isRecord(value) || typeof value.kind !== "string") {
        return false;
    }
    switch (value.kind) {
        case "ruleApply":
            return typeof value.hostActiveName === "string" &&
                typeof value.ruleName === "string" &&
                (value.reversePremiseName === undefined || typeof value.reversePremiseName === "string") &&
                isStringOrStringArrayMap(value.matched) &&
                isStringMap(value.created) &&
                isDerivedDrawingTraceArray(value.derived);
        case "duplicate":
            return typeof value.hostActiveName === "string" &&
                typeof value.originalId === "string" &&
                typeof value.createdId === "string" &&
                isRecord(value.dependencies) &&
                Object.values(value.dependencies).every(id => typeof id === "string" || isStringArray(id)) &&
                isRecord(value.data) &&
                typeof value.layerId === "string";
        case "merge":
            return typeof value.hostActiveName === "string" &&
                typeof value.firstId === "string" &&
                typeof value.secondId === "string";
        case "dataChange":
            return typeof value.hostActiveName === "string" &&
                isDataChangeMap(value.changes);
        case "prove":
            return typeof value.hostActiveName === "string" &&
                (value.match === null || isStringMap(value.match));
        default:
            return false;
    }
}

function normalizeStep(value: unknown): ProofTraceStep | null {
    if (!isRecord(value) || typeof value.kind !== "string") {
        return null;
    }
    switch (value.kind) {
        case "ruleApply": {
            if (typeof value.hostActiveName !== "string" ||
                typeof value.ruleName !== "string" ||
                (value.reversePremiseName !== undefined && typeof value.reversePremiseName !== "string") ||
                !isStringMap(value.created) ||
                !isDerivedDrawingTraceArray(value.derived)) {
                return null;
            }
            const matched = normalizeMatch(value.matched, false);
            if (!matched.ok) {
                return null;
            }
            return {
                kind: "ruleApply",
                hostActiveName: value.hostActiveName,
                ruleName: value.ruleName,
                ...(typeof value.reversePremiseName === "string" ? { reversePremiseName: value.reversePremiseName } : {}),
                matched: matched.value!,
                created: { ...value.created },
                derived: value.derived.map(item => item.created
                    ? { name: item.name, created: { ...item.created } }
                    : { name: item.name })
            };
        }
        case "dataChange": {
            if (typeof value.hostActiveName !== "string" || !isDataChangeMap(value.changes)) {
                return null;
            }
            const changes: Record<string, Record<string, TraceDataValue | null>> = Object.create(null);
            for (const [artefactId, fields] of Object.entries(value.changes)) {
                const copiedFields: Record<string, TraceDataValue | null> = Object.create(null);
                for (const [field, fieldValue] of Object.entries(fields)) {
                    copiedFields[field] = Array.isArray(fieldValue) ? [...fieldValue] as [number, number] : fieldValue;
                }
                changes[artefactId] = copiedFields;
            }
            return {
                kind: "dataChange",
                hostActiveName: value.hostActiveName,
                changes
            };
        }
        case "prove": {
            if (typeof value.hostActiveName !== "string") {
                return null;
            }
            const match = normalizeMatch(value.match, true);
            if (!match.ok) {
                return null;
            }
            return {
                kind: "prove",
                hostActiveName: value.hostActiveName,
                match: match.value
            };
        }
        default:
            return isProofTraceStep(value) ? value : null;
    }
}

/**
 * Validate a trace and normalise legacy match fields. Older exports stored
 * matches as arrays of `[from, to]` pairs; the current form is a map.
 */
export function normalizeProofTrace(value: unknown): ProofTrace | null {
    if (!isRecord(value) ||
        value.version !== PROOF_TRACE_VERSION ||
        typeof value.drawingName !== "string" ||
        !isStringArray(value.usedRuleNames) ||
        !Array.isArray(value.steps)) {
        return null;
    }
    const steps: ProofTraceStep[] = [];
    for (const step of value.steps) {
        const normalized = normalizeStep(step);
        if (!normalized) {
            return null;
        }
        steps.push(normalized);
    }
    return {
        version: PROOF_TRACE_VERSION,
        drawingName: value.drawingName,
        usedRuleNames: [...value.usedRuleNames],
        steps
    };
}

export function isProofTrace(value: unknown): value is ProofTrace {
    return isRecord(value) &&
        value.version === PROOF_TRACE_VERSION &&
        typeof value.drawingName === "string" &&
        isStringArray(value.usedRuleNames) &&
        Array.isArray(value.steps) &&
        value.steps.every(isProofTraceStep);
}

export function parseProofTrace(value: unknown): ProofTrace {
    const trace = normalizeProofTrace(value);
    if (!trace) {
        throw new Error("Consistency Check Failed: Invalid proof trace.");
    }
    return trace;
}

function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
        return false;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
            return false;
        }
        return a.every((item, index) => deepEqual(item, b[index]));
    }
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) {
        return false;
    }
    return aKeys.every(key =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
    );
}

/** Structural equality for traces, ignoring object key order. */
export function proofTracesEqual(a: ProofTrace | null | undefined, b: ProofTrace | null | undefined): boolean {
    return deepEqual(a ?? null, b ?? null);
}
