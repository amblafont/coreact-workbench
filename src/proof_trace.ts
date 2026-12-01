/**
 * A serializable record of the moves that produced a Rocq proof script.
 *
 * The trace is stored on the rule drawing that owns the recorded script. It
 * stores identifiers and the minimal inputs of every recording step, not
 * drawing snapshots: replay rebuilds the proof state from the archive (the
 * rule is the start-of-recording snapshot) and re-applies each move.
 */
export const PROOF_TRACE_VERSION = 1;

/** A rule application, including the match it was applied with. */
export interface RuleApplyTraceStep {
    kind: "ruleApply";
    order: "first" | "second";
    hostActiveName: string;
    ruleName: string;
    /** Pairs of `[rule artefact id, matched host artefact id]`. */
    matched: Array<[string, string]>;
    /** Names used for the derived premise drawings, in order. */
    derivedNames: string[];
}

/**
 * A rename (and, for a direct label edit, the label that caused it). The label
 * is needed on replay because later rule applications substitute `$label`.
 */
export interface RenameTraceStep {
    kind: "rename";
    hostActiveName: string;
    oldFieldName: string;
    newFieldName: string;
    artefactId?: string;
    newLabel?: string | null;
}

/** An artefact duplication. */
export interface DuplicateTraceStep {
    kind: "duplicate";
    hostActiveName: string;
    originalId: string;
    createdId: string;
    dependencies: Record<string, string>;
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

/** A successful proof of a goal layer. */
export interface ProveTraceStep {
    kind: "prove";
    hostActiveName: string;
    layerId: string | null;
    /** Pairs of `[conclusion artefact id, matched host artefact id]`. */
    match: Array<[string, string]> | null;
}

export type ProofTraceStep =
    | RuleApplyTraceStep
    | RenameTraceStep
    | DuplicateTraceStep
    | MergeTraceStep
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

function isPairArray(value: unknown): value is Array<[string, string]> {
    return Array.isArray(value) && value.every(pair =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string"
    );
}

function isProofTraceStep(value: unknown): value is ProofTraceStep {
    if (!isRecord(value) || typeof value.kind !== "string") {
        return false;
    }
    switch (value.kind) {
        case "ruleApply":
            return (value.order === "first" || value.order === "second") &&
                typeof value.hostActiveName === "string" &&
                typeof value.ruleName === "string" &&
                isPairArray(value.matched) &&
                isStringArray(value.derivedNames);
        case "rename":
            return typeof value.hostActiveName === "string" &&
                typeof value.oldFieldName === "string" &&
                typeof value.newFieldName === "string" &&
                (value.artefactId === undefined || typeof value.artefactId === "string") &&
                (value.newLabel === undefined || value.newLabel === null || typeof value.newLabel === "string");
        case "duplicate":
            return typeof value.hostActiveName === "string" &&
                typeof value.originalId === "string" &&
                typeof value.createdId === "string" &&
                isRecord(value.dependencies) &&
                Object.values(value.dependencies).every(id => typeof id === "string") &&
                isRecord(value.data) &&
                typeof value.layerId === "string";
        case "merge":
            return typeof value.hostActiveName === "string" &&
                typeof value.firstId === "string" &&
                typeof value.secondId === "string";
        case "prove":
            return typeof value.hostActiveName === "string" &&
                (value.layerId === null || typeof value.layerId === "string") &&
                (value.match === null || isPairArray(value.match));
        default:
            return false;
    }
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
    if (!isProofTrace(value)) {
        throw new Error("Consistency Check Failed: Invalid proof trace.");
    }
    return value;
}

/** Structural equality for traces, used to find the drawing a trace belongs to. */
export function proofTracesEqual(a: ProofTrace | null | undefined, b: ProofTrace | null | undefined): boolean {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
