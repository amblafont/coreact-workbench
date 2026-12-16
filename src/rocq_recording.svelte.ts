import { SvelteMap } from 'svelte/reactivity';
import { Artefact, Drawing, DrawingStore, SortStore } from "./index.svelte.ts";
import type { DataAttributeValue, DerivedRule } from "./index.svelte.ts";
import { isChainPath } from "./core/chainPaths";
import { drawingExportNames, ruleTypeInfo, newExportRegistry, NameRegistry, planFieldRenames, renderExactTerm, renderForallChain, renderSigma, sanitizeIdent, rocqSortIdent, findSharedStructurePrefix, renderChainPathRocq } from "./rocq_export";
import type { FieldNameSnapshot, LayerElement, RuleTypeInfo } from "./rocq_export";
import { isSafeDataField, isTraceDataValue, PROOF_TRACE_VERSION } from "./proof_trace";
import type { DataChangeTraceStep, DerivedDrawingTraceStep, ProofTrace, ProofTraceStep } from "./proof_trace";

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Convert a source-artefact -> created-artefact map into trace ids. */
function traceCreatedIds(created: Map<Artefact, Artefact> | undefined): Record<string, string> {
    const ids: Record<string, string> = {};
    if (created) {
        for (const [source, target] of created) {
            ids[source.id] = target.id;
        }
    }
    return ids;
}

function substituteRuleNames(s: string, rootNameToHost: Map<string, string>): string {
    // Substitute rule root names for their matched host names in two passes so
    // a host name can never be re-matched by another substitution.
    const substitutions = [...rootNameToHost.entries()].sort(([a], [b]) => b.length - a.length);
    let out = s;
    const tokens: string[] = [];
    substitutions.forEach(([ruleName], i) => {
        const token = `\u0001${i}\u0001`;
        tokens.push(rootNameToHost.get(ruleName)!);
        out = out.replace(new RegExp(`\\b${escapeRegExp(ruleName)}\\b`, "g"), token);
    });
    tokens.forEach((hostName, i) => {
        out = out.split(`\u0001${i}\u0001`).join(hostName);
    });
    return out;
}

function mapElements(elements: LayerElement[], rootNameToHost: Map<string, string>): LayerElement[] {
    return elements.map(el => ({ ...el, type: substituteRuleNames(el.type, rootNameToHost) }));
}

function mapElementsToHost(elements: LayerElement[], rootNameToHost: Map<string, string>): LayerElement[] {
    return elements.map(el => ({
        ...el,
        name: el.kind === "equation" ? el.name : rootNameToHost.get(el.name) ?? el.name,
        type: substituteRuleNames(el.type, rootNameToHost)
    }));
}

function renderPremiseType(
    premiseElements: LayerElement[],
    childElements: LayerElement[],
    rootNameToHost: Map<string, string>
): string {
    return renderForallChain(mapElements(premiseElements, rootNameToHost), renderSigma(mapElements(childElements, rootNameToHost)));
}

function renderPremiseLemmaType(
    rootElements: LayerElement[],
    premiseElements: LayerElement[],
    childElements: LayerElement[],
    rootNameToHost: Map<string, string>
): string {
    const premiseType = renderPremiseType(premiseElements, childElements, rootNameToHost);
    return renderForallChain(mapElementsToHost(rootElements, rootNameToHost), premiseType);
}

// Names to pass to `intros_sigma_named` for the forall binders of a goal.
// Sigma binders are introduced later by `destruct_sigma`, so they are not part
// of this list. Equalities are introduced as `_` and removed by `subst_all ()`.
function computeIntroNames(
    binders: LayerElement[],
    mapElement: (el: LayerElement) => LayerElement = el => el
): string[] {
    return binders.map(mapElement).map(el => el.kind === "equation" ? "_" : el.name);
}

function renderIntroLine(names: string[]): string {
    return names.length > 0 ? `intros_sigma_named ${names.join(" ")}.` : "intros_sigma_named.";
}

export interface RecordedStatementInfo {
    drawingName: string;
    lemmaName: string;
    proved: boolean;
    isMain: boolean;
}

interface InlineSubgoal {
    index: number;
    lemmaName: string;
}

interface PendingLabelBatch {
    before: FieldNameSnapshot;
    after: FieldNameSnapshot;
    labels: Map<string, { oldLabel: string | null; newLabel: string | null }>;
}

function cloneFieldNameSnapshot(snapshot: FieldNameSnapshot): FieldNameSnapshot {
    return {
        fieldNames: new Map(snapshot.fieldNames),
        equalityFieldNames: new Map([...snapshot.equalityFieldNames].map(([id, names]) => [id, [...names]]))
    };
}

function clonePendingData(pending: Map<string, DataChangeTraceStep["changes"]>): Map<string, DataChangeTraceStep["changes"]> {
    const out = new Map<string, DataChangeTraceStep["changes"]>();
    for (const [host, changes] of pending) {
        const copiedChanges: DataChangeTraceStep["changes"] = Object.create(null);
        for (const [artefactId, fields] of Object.entries(changes)) {
            const copiedFields: Record<string, DataChangeTraceStep["changes"][string][string]> = Object.create(null);
            for (const [field, value] of Object.entries(fields)) {
                copiedFields[field] = Array.isArray(value) ? [...value] as [number, number] : value;
            }
            copiedChanges[artefactId] = copiedFields;
        }
        out.set(host, copiedChanges);
    }
    return out;
}

function clonePendingLabels(pending: Map<string, PendingLabelBatch>): Map<string, PendingLabelBatch> {
    const out = new Map<string, PendingLabelBatch>();
    for (const [host, batch] of pending) {
        out.set(host, {
            before: cloneFieldNameSnapshot(batch.before),
            after: cloneFieldNameSnapshot(batch.after),
            labels: new Map([...batch.labels].map(([id, labels]) => [id, { ...labels }]))
        });
    }
    return out;
}

interface RecordedStatementUndoState {
    drawingName: string;
    lemmaName: string;
    lemmaType: string;
    isMain: boolean;
    introNames: string[];
    bodyLines: string[];
    proved: boolean;
    conclusionLayerId: string | null;
    ruleInfo: RuleTypeInfo | null;
    inlineSubgoals: InlineSubgoal[];
    proofClosedAt: number | null;
}

export interface RocqRecorderUndoState {
    active: boolean;
    mainName: string | null;
    sortStore: SortStore | null;
    snapshot: Drawing | null;
    traceDrawingName: string | null;
    traceSteps: ProofTraceStep[];
    usedRuleNames: string[];
    pendingData: Map<string, DataChangeTraceStep["changes"]>;
    pendingLabels: Map<string, PendingLabelBatch>;
    statements: Array<[string, RecordedStatementUndoState]>;
}

class RecordedStatement {
    readonly drawingName: string;
    readonly lemmaName: string;
    readonly lemmaType: string;
    readonly isMain: boolean;
    introNames = $state<string[]>([]);
    bodyLines = $state<string[]>([]);
    proved = $state(false);
    conclusionLayerId = $state<string | null>(null);
    ruleInfo = $state<RuleTypeInfo | null>(null);
    inlineSubgoals = $state<InlineSubgoal[]>([]);
    proofClosedAt = $state<number | null>(null);

    constructor(init: {
        drawingName: string;
        lemmaName: string;
        lemmaType: string;
        introNames: string[];
        isMain: boolean;
        conclusionLayerId: string | null;
        ruleInfo: RuleTypeInfo | null;
    }) {
        this.drawingName = init.drawingName;
        this.lemmaName = init.lemmaName;
        this.lemmaType = init.lemmaType;
        this.isMain = init.isMain;
        this.conclusionLayerId = init.conclusionLayerId;
        this.ruleInfo = init.ruleInfo;
        this.setIntro(init.introNames);
    }

    setIntro(names: string[]): void {
        this.introNames = names;
        const line = renderIntroLine(names);
        if (this.bodyLines.length === 0) {
            this.bodyLines.push(line);
        } else {
            this.bodyLines[0] = line;
        }
    }
}

export class RocqRecorder {
    private active = $state(false);
    private mainName = $state<string | null>(null);
    private sortStore = $state<SortStore | null>(null);
    private statements = new SvelteMap<string, RecordedStatement>();
    private snapshot: Drawing | null = null;
    // Store names of the rules applied during the recording, in first-use order.
    // Used when the recording stops to offer the recorded proof together with
    // every rule it references.
    private usedRuleNames = new Set<string>();
    // Serializable record of the proof-relevant moves made during the recording.
    private traceDrawingName: string | null = null;
    private traceSteps: ProofTraceStep[] = [];
    // Data edits are buffered until the next proof-affecting step, so all edits
    // in one interval become a single trace step per host. Labels are buffered
    // too: only their final value matters, and the renames they imply are
    // derived from the field names before and after the batch.
    private pendingData = new Map<string, DataChangeTraceStep["changes"]>();
    private pendingLabels = new Map<string, PendingLabelBatch>();

    public isActive(): boolean {
        return this.active;
    }

    public getUsedRuleNames(): string[] {
        return [...this.usedRuleNames];
    }

    public getRecordedDrawingName(): string | null {
        return this.mainName;
    }

    public takeSnapshot(): Drawing | null {
        const snapshot = this.snapshot;
        this.snapshot = null;
        return snapshot;
    }

    /**
     * Abandon the current recording without emitting or attaching a proof.
     * Used when the whole workspace is cleared.
     */
    public discard(): void {
        this.active = false;
        this.mainName = null;
        this.sortStore = null;
        this.statements.clear();
        this.snapshot = null;
        this.usedRuleNames.clear();
        this.traceDrawingName = null;
        this.traceSteps = [];
        this.pendingData.clear();
        this.pendingLabels.clear();
    }

    public captureUndoState(): RocqRecorderUndoState {
        return {
            active: this.active,
            mainName: this.mainName,
            sortStore: this.sortStore,
            snapshot: this.snapshot,
            traceDrawingName: this.traceDrawingName,
            traceSteps: JSON.parse(JSON.stringify(this.traceSteps)),
            usedRuleNames: [...this.usedRuleNames],
            pendingData: clonePendingData(this.pendingData),
            pendingLabels: clonePendingLabels(this.pendingLabels),
            statements: Array.from(this.statements.entries()).map(([key, stmt]) => [key, {
                drawingName: stmt.drawingName,
                lemmaName: stmt.lemmaName,
                lemmaType: stmt.lemmaType,
                isMain: stmt.isMain,
                introNames: [...stmt.introNames],
                bodyLines: [...stmt.bodyLines],
                proved: stmt.proved,
                conclusionLayerId: stmt.conclusionLayerId,
                ruleInfo: stmt.ruleInfo,
                inlineSubgoals: stmt.inlineSubgoals.map(s => ({ ...s })),
                proofClosedAt: stmt.proofClosedAt
            }])
        };
    }

    public restoreUndoState(state: RocqRecorderUndoState): void {
        this.active = state.active;
        this.mainName = state.mainName;
        this.sortStore = state.sortStore;
        this.snapshot = state.snapshot;
        this.traceDrawingName = state.traceDrawingName;
        this.traceSteps = JSON.parse(JSON.stringify(state.traceSteps));
        this.usedRuleNames = new Set(state.usedRuleNames);
        this.pendingData = clonePendingData(state.pendingData);
        this.pendingLabels = clonePendingLabels(state.pendingLabels);
        this.statements.clear();
        for (const [key, s] of state.statements) {
            const stmt = new RecordedStatement({
                drawingName: s.drawingName,
                lemmaName: s.lemmaName,
                lemmaType: s.lemmaType,
                introNames: [...s.introNames],
                isMain: s.isMain,
                conclusionLayerId: s.conclusionLayerId,
                ruleInfo: s.ruleInfo
            });
            stmt.bodyLines = [...s.bodyLines];
            stmt.proved = s.proved;
            stmt.inlineSubgoals = s.inlineSubgoals.map(g => ({ ...g }));
            stmt.proofClosedAt = s.proofClosedAt;
            this.statements.set(key, stmt);
        }
    }

    public start(drawing: Drawing, activeDrawingName: string, sortStore: SortStore): void {
        this.mainName = activeDrawingName;
        this.sortStore = sortStore;
        this.statements.clear();
        this.usedRuleNames.clear();
        this.traceDrawingName = activeDrawingName;
        this.traceSteps = [];
        this.pendingData.clear();
        this.pendingLabels.clear();

        const exportNames = drawingExportNames(drawing, activeDrawingName, sortStore);
        const moduleName = exportNames.moduleName;

        const rootLayers = drawing.getAllLayers().filter(l => l.parentId === null);
        if (rootLayers.length === 0) {
            throw new Error(`Consistency Check Failed: Recorded drawing '${activeDrawingName}' has no root layer.`);
        }

        const registry = newExportRegistry(sortStore);
        const info = ruleTypeInfo(drawing, activeDrawingName, sortStore, registry, { reserveParam: false, includePremises: false });
        const lemmaName = `${moduleName}_rule`;

        this.statements.set(activeDrawingName, new RecordedStatement({
            drawingName: activeDrawingName,
            lemmaName,
            lemmaType: info.type,
            introNames: computeIntroNames(info.rootElements),
            isMain: true,
            conclusionLayerId: info.conclusionLayerId,
            ruleInfo: info
        }));

        this.snapshot = DrawingStore.cloneDrawing(drawing, sortStore);

        this.active = true;
    }

    public getRecordedStatements(): RecordedStatementInfo[] {
        return Array.from(this.statements.values()).map(s => ({
            drawingName: s.drawingName,
            lemmaName: s.lemmaName,
            proved: s.proved,
            isMain: s.isMain
        }));
    }

    public statementInfo(drawingName: string): RecordedStatementInfo | null {
        const stmt = this.statements.get(drawingName);
        if (!stmt) {
            return null;
        }
        return {
            drawingName: stmt.drawingName,
            lemmaName: stmt.lemmaName,
            proved: stmt.proved,
            isMain: stmt.isMain
        };
    }

    // The first subgoal still awaiting a proof. `statements` is a SvelteMap, so
    // iteration follows registration order, which is the order the premise goals
    // are attached to the rule application.
    public nextPendingSubgoal(): RecordedStatementInfo | null {
        for (const stmt of this.statements.values()) {
            if (!stmt.isMain && !stmt.proved) {
                return {
                    drawingName: stmt.drawingName,
                    lemmaName: stmt.lemmaName,
                    proved: stmt.proved,
                    isMain: stmt.isMain
                };
            }
        }
        return null;
    }

    private statementFor(hostActiveName: string): RecordedStatement | null {
        if (!this.active) {
            return null;
        }
        return this.statements.get(hostActiveName) ?? null;
    }

    private emitRename(stmt: RecordedStatement, from: string, to: string): void {
        if (from !== to) {
            stmt.bodyLines.push(`rename ${from} into ${to}.`);
        }
    }

    private flushPendingData(options: { labelsOnly?: boolean } = {}): void {
        const labelsOnly = options.labelsOnly === true;
        for (const [hostActiveName, changes] of this.pendingData) {
            let emittedChanges = changes;
            if (labelsOnly) {
                const labelChanges: DataChangeTraceStep["changes"] = Object.create(null);
                for (const [artefactId, fields] of Object.entries(changes)) {
                    if (Object.prototype.hasOwnProperty.call(fields, "label")) {
                        const copied: Record<string, DataChangeTraceStep["changes"][string][string]> = Object.create(null);
                        copied.label = fields.label;
                        labelChanges[artefactId] = copied;
                    }
                }
                emittedChanges = labelChanges;
            }
            if (Object.keys(emittedChanges).length === 0) {
                continue;
            }

            const batch = this.pendingLabels.get(hostActiveName);
            if (batch) {
                const labelChanged = [...batch.labels.values()].some(
                    labels => labels.oldLabel !== labels.newLabel
                );
                if (labelChanged) {
                    const stmt = this.statementFor(hostActiveName);
                    if (stmt) {
                        this.revertProof(stmt);
                        for (const rename of planFieldRenames(batch.before, batch.after)) {
                            this.emitRename(stmt, rename.from, rename.to);
                        }
                    }
                }
                this.pendingLabels.delete(hostActiveName);
            }

            this.traceSteps.push({
                kind: "dataChange",
                hostActiveName,
                changes: emittedChanges
            });
        }

        if (labelsOnly) {
            for (const [hostActiveName, changes] of [...this.pendingData]) {
                for (const fields of Object.values(changes)) {
                    delete fields.label;
                }
                if (Object.keys(changes).length === 0) {
                    this.pendingData.delete(hostActiveName);
                }
            }
        } else {
            this.pendingData.clear();
        }
    }

    private recordTraceStep(step: ProofTraceStep): void {
        this.flushPendingData();
        this.traceSteps.push(step);
    }

    /**
     * Buffer an artefact data edit. All edits between two proof-affecting
     * steps are compressed into one `dataChange` step, with the last write to
     * each field winning. Edits after the final proof step are not traced.
     */
    public recordDataChange(
        hostActiveName: string,
        artefactId: string,
        field: string,
        value: DataAttributeValue | null
    ): void {
        if (!this.statementFor(hostActiveName)) {
            return;
        }
        if (artefactId.length === 0 || !isSafeDataField(field)) {
            throw new Error(`Consistency Check Failed: Unsafe data change '${artefactId}.${field}'.`);
        }
        if (!isTraceDataValue(value)) {
            throw new Error(`Consistency Check Failed: Unsupported data change value.`);
        }

        let changes: DataChangeTraceStep["changes"] | undefined = this.pendingData.get(hostActiveName);
        if (!changes) {
            const created: DataChangeTraceStep["changes"] = Object.create(null);
            this.pendingData.set(hostActiveName, created);
            changes = created;
        }
        let fields = changes[artefactId];
        if (!fields) {
            const created: Record<string, DataChangeTraceStep["changes"][string][string]> = Object.create(null);
            changes[artefactId] = created;
            fields = created;
        }
        fields[field] = Array.isArray(value) ? [...value] as [number, number] : value;
    }

    /**
     * Buffer a label edit. Like other data changes, only the final label value
     * in an interval matters. The field-name snapshots are used when the batch
     * is flushed to derive the binders that need renaming.
     */
    public recordLabelChange(
        hostActiveName: string,
        artefactId: string,
        oldLabel: string | null,
        newLabel: string | null,
        before: FieldNameSnapshot,
        after: FieldNameSnapshot
    ): void {
        if (oldLabel === newLabel || !this.statementFor(hostActiveName)) {
            return;
        }
        this.recordDataChange(hostActiveName, artefactId, "label", newLabel);

        let batch = this.pendingLabels.get(hostActiveName);
        if (!batch) {
            batch = { before, after, labels: new Map() };
            this.pendingLabels.set(hostActiveName, batch);
        } else {
            batch.after = after;
        }
        const existing = batch.labels.get(artefactId);
        batch.labels.set(artefactId, {
            oldLabel: existing ? existing.oldLabel : oldLabel,
            newLabel
        });
    }

    // A recorded proof is tied to the drawing state at the moment it closed.
    // Recording any further step supersedes that closed proof: drop the stale
    // closing `exact ...` line and revert to pending so the exported script
    // degrades to `Admitted.` unless the drawing is re-proven afterwards.
    private revertProof(stmt: RecordedStatement): void {
        if (!stmt.proved) {
            return;
        }
        if (stmt.proofClosedAt !== null) {
            stmt.bodyLines.splice(stmt.proofClosedAt, 1);
        }
        stmt.proved = false;
        stmt.proofClosedAt = null;
    }

    private registerSubgoal(drawingName: string, lemmaName: string, lemmaType: string, introNames: string[]): void {
        if ([...this.statements.values()].some(s => s.lemmaName === lemmaName)) {
            return;
        }
        this.statements.set(drawingName, new RecordedStatement({
            drawingName,
            lemmaName,
            lemmaType,
            introNames,
            isMain: false,
            conclusionLayerId: null,
            ruleInfo: null
        }));
    }

    public recordRuleApply(
        ruleDrawing: Drawing,
        savedRuleName: string,
        application: { matchedArtefacts: Map<Artefact, Artefact> },
        hostDrawing: Drawing,
        applicationResult: { artefacts: Artefact[]; created: Map<Artefact, Artefact>; derivedNames?: string[]; derived?: DerivedRule[] },
        hostActiveName: string,
        sortStore: SortStore,
        /**
         * Set when `ruleDrawing` is a reverse rule generated on demand from a
         * reversible second-order rule's premise (see
         * `generateFirstOrderReverseRules`), instead of a drawing stored under
         * `savedRuleName`. `savedRuleName` is still the display name used to
         * name the generated proof artifacts (so it stays
         * `${ruleName} > ${premiseName} (reverse)`), but the trace and the
         * structure's used-rule tracking reference the real stored rule
         * (`reverseOf.ruleName`) plus the premise it was generated from, so
         * replay can regenerate the exact same reverse rule again.
         */
        reverseOf?: { ruleName: string; premiseName: string }
    ): void {
        const stmt = this.statementFor(hostActiveName);
        if (!stmt) {
            return;
        }
        this.flushPendingData();
        this.usedRuleNames.add(reverseOf ? reverseOf.ruleName : savedRuleName);
        this.revertProof(stmt);

        const ruleNames = drawingExportNames(ruleDrawing, savedRuleName, sortStore);

        const ruleRoot = ruleDrawing.getAllLayers().find(l => l.parentId === null);
        if (!ruleRoot) {
            throw new Error(`Consistency Check Failed: Applied rule '${savedRuleName}' has no root layer.`);
        }

        const hostNames = drawingExportNames(hostDrawing, hostActiveName, sortStore);

        // Map pattern artefact ID -> matched host artefact ID or ID list
        const matchMap = new Map<string, string | string[]>();
        const matchedArtMap = new Map<string, Artefact>();
        for (const [pArt, hArt] of application.matchedArtefacts.entries()) {
            const pId = pArt.id;
            matchedArtMap.set(pId, hArt);
            if (isChainPath(hArt)) {
                matchMap.set(pId, hArt.elements.map(el => el.id));
            } else {
                matchMap.set(pId, hArt.id);
            }
        }
        const createdIds = traceCreatedIds(applicationResult.created);

        // The rule's own structure: root elements give the canonical
        // (dependency-ordered) argument order of the exported rule parameter.
        const rootChildren = ruleDrawing.getAllLayers().filter(l => l.parentId === ruleRoot.id);
        const hasConclusion = rootChildren.some(child => {
            const childrenOfChild = ruleDrawing.getAllLayers().filter(l => l.parentId === child.id);
            return childrenOfChild.length === 0;
        });
        const ruleInfo = ruleTypeInfo(ruleDrawing, savedRuleName, sortStore, newExportRegistry(sortStore), {
            reserveParam: true,
            includePremises: hasConclusion
        });
        const ruleParam = ruleInfo.paramName ?? ruleNames.ruleParam;
        if (!ruleParam) {
            throw new Error(`Consistency Check Failed: Rule '${savedRuleName}' has no exported rule parameter.`);
        }

        // Build the rule argument list in the exported type's binder order
        // (artefacts and equalities interleaved topologically).
        const tupleValues: string[] = [];
        for (const el of ruleInfo.rootElements) {
            if (el.kind === "equation") {
                // After the header's `subst_all ().` the matched host arguments are
                // definitionally equal, so the constraint is satisfied by `eq_refl`.
                tupleValues.push("eq_refl");
                continue;
            }
            const artefactId = el.artefactId;
            if (!artefactId) {
                throw new Error(`Consistency Check Failed: Rule element '${el.name}' in '${savedRuleName}' has no artefact id.`);
            }
            const matchedHostArt = matchedArtMap.get(artefactId);
            if (!matchedHostArt) {
                throw new Error(`Consistency Check Failed: Pattern artefact '${artefactId}' was not matched in rule application.`);
            }
            if (isChainPath(matchedHostArt)) {
                tupleValues.push(renderChainPathRocq(hostNames.model, sortStore, hostNames.model.layerOrder[0].id, matchedHostArt));
            } else {
                const hostFieldName = hostNames.fieldNames.get(matchedHostArt.id);
                if (!hostFieldName) {
                    throw new Error(`Consistency Check Failed: No field name assigned for matched host artefact '${matchedHostArt.id}'.`);
                }
                tupleValues.push(hostFieldName);
            }
        }

        const argsStr = tupleValues.join(" ");

        // Names for the conclusion binders, in the exported conclusion's
        // (dependency-ordered) order, always sourced from the host layer:
        // created host copies for artefacts/equalities. Equality binders keep
        // a real name here because `assertName` needs an identifier, but the
        // `destruct_sigma` pattern masks them out (see below).
        const ruleArtById = new Map<string, Artefact>();
        for (const ruleArt of ruleDrawing.getArtefacts()) {
            ruleArtById.set(ruleArt.id, ruleArt);
        }

        // A conclusion equality may have no usable host field name: either its
        // two children match the same host artefact, so no copy is created (see
        // applyRuleConclusion), or it was consolidated into another equality
        // later in the same rule application and is no longer in the host.
        // Such an element is masked with `_` in the `destruct_sigma` pattern,
        // but `assertName` still needs an identifier on the assert paths, and
        // Rocq rejects both `_` there and a name already used in the goal. Mint
        // a fresh one against all the names the host already uses.
        const placeholderNames = new NameRegistry([
            ...hostNames.fieldNames.values(),
            ...[...hostNames.equalityFieldNames.values()].flat()
        ]);

        const conclusionHostNames = ruleInfo.conclusionElements.map(el => {
            const ruleArt = el.artefactId ? ruleArtById.get(el.artefactId) : undefined;
            if (!ruleArt) {
                throw new Error(`Consistency Check Failed: Conclusion element '${el.name}' in rule '${savedRuleName}' has no artefact id.`);
            }
            const hostCopy = applicationResult.created.get(ruleArt);
            if (!hostCopy) {
                if (el.kind === "equation") {
                    return placeholderNames.unique("eq");
                }
                throw new Error(`Consistency Check Failed: No created host artefact for conclusion element '${el.name}' in rule '${savedRuleName}'.`);
            }
            const hostId = hostCopy.id;
            const hostFieldName = el.kind === "equation"
                ? hostNames.equalityFieldNames.get(hostId)?.[el.eqIndex ?? 0] ?? hostNames.fieldNames.get(hostId)
                : hostNames.fieldNames.get(hostId);
            if (!hostFieldName) {
                if (el.kind === "equation") {
                    return placeholderNames.unique("eq");
                }
                throw new Error(`Consistency Check Failed: No field name assigned for created host artefact '${el.name}' in rule '${savedRuleName}'.`);
            }
            return hostFieldName;
        });

        // `destruct_sigma` runs `subst_all ()` right after every `destruct`, so
        // an equality binder never survives as a hypothesis: the tactic either
        // eliminates it itself or the remaining `try (...)` fallback swallows the
        // recursive call. Its host name would therefore be dead weight, and worse,
        // it can clash with a name already in the goal. Mask those binders with
        // `_` so `generate_name` picks a fresh anonymous name instead.
        const conclusionDestructPattern = ruleInfo.conclusionElements.map((el, i) => el.kind === "equation" ? "_" : conclusionHostNames[i]);

        const assertName = conclusionHostNames[0] ?? "eq";
        const conclusionArity = ruleInfo.conclusionElements.length;

        // Second-order rules: pass a hole for each premise instead of asserting
        // it beforehand. `destruct_sigma` unshelves those holes, so the recorded
        // proof of each derived drawing is inserted as a brace block immediately
        // after the application. The derived drawing is registered as its own
        // recorded statement (a subgoal); when it stays unproved its inline proof
        // degrades to `admit`. and the enclosing lemma ends with `Admitted.`.
        const rootNameToHost = new Map<string, string>();
        ruleInfo.rootElements.forEach((el, i) => rootNameToHost.set(el.name, tupleValues[i]));

        // The premise layers in the same order as ruleInfo.premiseLayers: the
        // root's children that have a child layer of their own.
        const premiseLayerDefs = rootChildren.filter(child => {
            const childrenOfChild = ruleDrawing.getAllLayers().filter(l => l.parentId === child.id);
            return childrenOfChild.length > 0;
        });
        if (premiseLayerDefs.length !== ruleInfo.premiseLayers.length) {
            throw new Error(`Consistency Check Failed: Premise layer mismatch in rule '${savedRuleName}'.`);
        }

        const premiseSubgoals: Array<{ lemmaName: string }> = [];
        const derivedSteps: DerivedDrawingTraceStep[] = [];
        for (let k = 0; k < ruleInfo.premiseLayers.length; k++) {
            const premise = ruleInfo.premiseLayers[k];
            const derivedName = `${hostActiveName} > ${savedRuleName} > ${premiseLayerDefs[k].name}`;
            const derivedDrawingName = (applicationResult.derivedNames && applicationResult.derivedNames[k]) || derivedName;
            const derivedDrawing = applicationResult.derived?.[k];
            const derivedStep: DerivedDrawingTraceStep = { name: derivedDrawingName };
            if (derivedDrawing?.created) {
                derivedStep.created = traceCreatedIds(derivedDrawing.created);
            }
            derivedSteps.push(derivedStep);
            const lemmaName = `${sanitizeIdent(derivedDrawingName)}_rule`;

            const lemmaType = derivedDrawing
                ? ruleTypeInfo(derivedDrawing.drawing, derivedDrawingName, sortStore, newExportRegistry(sortStore), {
                    reserveParam: false,
                    includePremises: false
                }).type
                : renderPremiseLemmaType(ruleInfo.rootElements, premise.premiseElements, premise.childElements, rootNameToHost);

            // The inline goal is the premise type, so introduce only its own
            // binders. When a derived drawing exists, use its artefact names so
            // `intros_sigma_named` binds them exactly as the inlined proof body
            // expects, without a follow-up `rename`.
            const derivedExport = derivedDrawing?.created
                ? drawingExportNames(derivedDrawing.drawing, derivedDrawingName, sortStore)
                : null;
            const introNames = computeIntroNames(premise.premiseElements, el => {
                if (!derivedExport || !derivedDrawing?.created || el.kind === "equation") {
                    return el;
                }
                const ruleArt = el.artefactId ? ruleArtById.get(el.artefactId) : undefined;
                const derivedArt = ruleArt ? derivedDrawing.created.get(ruleArt) : undefined;
                if (!derivedArt) {
                    return el;
                }
                const derivedName = derivedExport.fieldNames.get(derivedArt.id);
                return derivedName ? { ...el, name: derivedName, artefactId: derivedArt.id } : el;
            });

            this.registerSubgoal(derivedDrawingName, lemmaName, lemmaType, introNames);
            premiseSubgoals.push({ lemmaName });
        }

        if (premiseSubgoals.length > 0) {
            const premiseHoles = premiseSubgoals.map(() => "_");
            const fullArgsStr = [...tupleValues, ...premiseHoles].join(" ");
            const destructPattern = conclusionDestructPattern.length > 0
                ? conclusionDestructPattern.join(" ")
                : "_";
            const applyIndex = stmt.bodyLines.length;
            stmt.bodyLines.push(`destruct_sigma (@${ruleParam} ${fullArgsStr}) as ${destructPattern}.`);
            for (const subgoal of premiseSubgoals) {
                stmt.inlineSubgoals.push({ index: applyIndex, lemmaName: subgoal.lemmaName });
            }
            this.recordTraceStep({
                kind: "ruleApply",
                hostActiveName,
                ruleName: reverseOf ? reverseOf.ruleName : savedRuleName,
                reversePremiseName: reverseOf?.premiseName,
                matched: Object.fromEntries(matchMap),
                created: createdIds,
                derived: derivedSteps
            });
            return;
        }

        if (conclusionArity === 0) {
            stmt.bodyLines.push(`assert (${assertName} := @${ruleParam} ${argsStr}).`);
        } else {
            stmt.bodyLines.push(`destruct_sigma (@${ruleParam} ${argsStr}) as ${conclusionDestructPattern.join(" ")}.`);
        }
        this.recordTraceStep({
            kind: "ruleApply",
            hostActiveName,
            ruleName: reverseOf ? reverseOf.ruleName : savedRuleName,
            reversePremiseName: reverseOf?.premiseName,
            matched: Object.fromEntries(matchMap),
            created: createdIds,
            derived: derivedSteps
        });
    }

    /**
     * Emit a binder rename into the script. Renames are not traced: the merge
     * and label data-change steps are enough to derive them again on replay.
     */
    public recordRename(oldFieldName: string, newFieldName: string, hostActiveName: string): void {
        const stmt = this.statementFor(hostActiveName);
        if (!stmt) {
            return;
        }
        this.flushPendingData();
        this.revertProof(stmt);
        this.emitRename(stmt, oldFieldName, newFieldName);
    }

    /**
     * Record a merge of two artefacts. The merge itself changes exported names;
     * replay recomputes the resulting renames from the before/after field names.
     */
    public recordMerge(firstId: string, secondId: string, hostActiveName: string): void {
        const stmt = this.statementFor(hostActiveName);
        if (!stmt) {
            return;
        }
        this.flushPendingData();
        this.recordTraceStep({
            kind: "merge",
            hostActiveName,
            firstId,
            secondId
        });
    }

    public recordDuplicate(
        hostDrawing: Drawing,
        original: Artefact,
        created: Artefact,
        hostActiveName: string,
        sortStore: SortStore
    ): void {
        const stmt = this.statementFor(hostActiveName);
        if (!stmt) {
            return;
        }
        this.flushPendingData();
        this.revertProof(stmt);

        const hostNames = drawingExportNames(hostDrawing, hostActiveName, sortStore);

        const originalId = original.id;
        const originalField = hostNames.fieldNames.get(originalId);
        if (!originalField) {
            throw new Error(`Consistency Check Failed: No field name assigned for original artefact '${original.data.label || original.sortName}'.`);
        }

        const createdId = created.id;
        const createdField = hostNames.fieldNames.get(createdId);
        if (!createdField) {
            throw new Error(`Consistency Check Failed: No field name assigned for created duplicate artefact '${created.data.label || created.sortName}'.`);
        }

        const sortDef = sortStore.getSort(created.sortName);
        if (!sortDef) {
            throw new Error(`Consistency Check Failed: Sort '${created.sortName}' is not defined.`);
        }

        const depFieldNames: string[] = [];
        const depIds: Record<string, string> = {};
        for (const [depKey] of Object.entries(sortDef.dependencies)) {
            const dep = created.dependencies[depKey];
            if (!dep) {
                throw new Error(`Consistency Check Failed: Missing dependency '${depKey}' for duplicated artefact.`);
            }
            const depId = dep.id;
            depIds[depKey] = depId;
            const depField = hostNames.fieldNames.get(depId);
            if (!depField) {
                throw new Error(`Consistency Check Failed: No field name assigned for dependency '${depKey}' of duplicated artefact.`);
            }
            depFieldNames.push(depField);
        }

        const sharedPrefix = findSharedStructurePrefix(sortStore.getSortNames());
        const sortIdent = rocqSortIdent(created.sortName, sharedPrefix);
        const typeStr = depFieldNames.length === 0 ? sortIdent : `${sortIdent} ${depFieldNames.join(" ")}`;
        stmt.bodyLines.push(`set (${createdField} := ${originalField} : ${typeStr}).`);
        this.recordTraceStep({
            kind: "duplicate",
            hostActiveName,
            originalId,
            createdId,
            dependencies: depIds,
            data: JSON.parse(JSON.stringify(created.data)),
            layerId: created.layerId
        });
    }

    // Returns true when this call is the one that closed the proof, so callers
    // can react to the goal being solved exactly once.
    public recordProveSuccess(hostDrawing: Drawing, layerId: string | null, match: Map<Artefact, Artefact> | null, hostActiveName: string): boolean {
        const stmt = this.statementFor(hostActiveName);
        if (!stmt) {
            return false;
        }
        this.flushPendingData();
        if (stmt.proved) {
            return false;
        }

        const traceMatch = match
            ? Object.fromEntries([...match.entries()].map(([live, parent]): [string, string] => [live.id, parent.id]))
            : null;
        const finishProve = (): true => {
            this.recordTraceStep({
                kind: "prove",
                hostActiveName,
                match: traceMatch
            });
            return true;
        };

        // Subgoal statements are registered before their goal layer is known;
        // resolve it lazily from the live drawing before deciding whether the
        // statement has a provable conclusion layer at all.
        if (!stmt.ruleInfo) {
            if (!this.sortStore) {
                throw new Error("Consistency Check Failed: No sort store available; start a recording before proving a layer.");
            }
            const info = ruleTypeInfo(hostDrawing, hostActiveName, this.sortStore, newExportRegistry(this.sortStore), {
                reserveParam: false,
                includePremises: false
            });
            stmt.ruleInfo = info;
            stmt.conclusionLayerId = info.conclusionLayerId;
        }

        // Do not refresh the intro names here. The proof body was recorded with
        // the names in effect at each step, and later field-name changes already
        // emitted explicit `rename` lines. Rewriting the intro to the final
        // names would leave earlier body lines referring to the pre-rename
        // binders. The closing `exact` below uses the current names, which are
        // consistent with those renames.

        if (stmt.conclusionLayerId === null) {
            stmt.bodyLines.push("exact I.");
            stmt.proved = true;
            stmt.proofClosedAt = stmt.bodyLines.length - 1;
            return finishProve();
        }

        if (layerId !== stmt.conclusionLayerId) {
            throw new Error(`Consistency Check Failed: Recording rule for drawing '${hostActiveName}' has conclusion layer '${stmt.conclusionLayerId}', cannot prove layer '${layerId}'.`);
        }
        if (!match) {
            throw new Error(`Consistency Check Failed: Recording rule for drawing '${hostActiveName}' has conclusion layer '${stmt.conclusionLayerId}' and requires a successful match to produce an exact proof term.`);
        }

        const info = stmt.ruleInfo;
        const hostNames = drawingExportNames(hostDrawing, hostActiveName, this.sortStore!);

        const idToLiveArt = new Map<string, Artefact>();
        for (const art of hostDrawing.getArtefacts()) {
            idToLiveArt.set(art.id, art);
        }

        const witnessFor = (el: LayerElement): string => {
            switch (el.kind) {
                case "artefact": {
                    const live = el.artefactId ? idToLiveArt.get(el.artefactId) : undefined;
                    const parent = live ? match.get(live) : undefined;
                    if (!parent) {
                        throw new Error(`Consistency Check Failed: No host parent matched for artefact '${el.artefactId}' in conclusion layer '${stmt.conclusionLayerId}'.`);
                    }
                    const parentDataId = parent.id;
                    const hostFieldName = hostNames.fieldNames.get(parentDataId);
                    if (!hostFieldName) {
                        throw new Error(`Consistency Check Failed: Matched parent for '${el.artefactId}' has no assigned field name in '${hostActiveName}'.`);
                    }
                    return hostFieldName;
                }
                case "equation":
                    return "eq_refl";
            }
        };

        stmt.bodyLines.push(`exact ${renderExactTerm(info.conclusionElements, witnessFor)}.`);
        stmt.proved = true;
        stmt.proofClosedAt = stmt.bodyLines.length - 1;
        return finishProve();
    }

    public stop(): string {
        return this.stopWithProofTrace().script;
    }

    public stopWithProofTrace(): { script: string; trace: ProofTrace } {
        if (!this.active) {
            throw new Error("Consistency Check Failed: Rocq recording is not active.");
        }
        // Ordinary data edits after the last proof step are dropped below, but a
        // label change can invalidate the proof and must still be applied.
        this.flushPendingData({ labelsOnly: true });
        this.active = false;

        const byLemmaName = new Map<string, RecordedStatement>();
        for (const s of this.statements.values()) {
            byLemmaName.set(s.lemmaName, s);
        }

        // A statement's proof is closed when its final `exact` was recorded, or
        // when an unproved main drawing has no conclusion layer and is trivially
        // finished by `exact I.`.
        const isClosed = (stmt: RecordedStatement): boolean => {
            const lastLine = stmt.bodyLines[stmt.bodyLines.length - 1] ?? "";
            const autoCloseMain = !stmt.proved && stmt.isMain && stmt.conclusionLayerId === null && !lastLine.startsWith("exact ");
            return (stmt.proved && lastLine.startsWith("exact ")) || autoCloseMain;
        };

        // Render a statement's proof, expanding inline subgoals recursively.
        // `unproved` is true whenever the statement's own goal is left open or
        // any inlined subgoal proof was admitted, in which case the enclosing
        // lemma must be closed with `Admitted.` rather than `Qed.`.
        const renderProof = (
            stmt: RecordedStatement,
            indent: string,
            takenNames: Set<string> = new Set()
        ): { lines: string[]; unproved: boolean } => {
            const lines: string[] = [];
            let unproved = !isClosed(stmt);
            const visibleNames = new Set(takenNames);
            stmt.bodyLines.forEach((line, i) => {
                const inlines = stmt.inlineSubgoals.filter(g => g.index === i);
                let emitted = line;
                if (i === 0) {
                    const names = stmt.introNames.map(name => {
                        if (name === "_") {
                            return "_";
                        }
                        if (visibleNames.has(name)) {
                            // An enclosing block already uses this name; let
                            // the tactic freshen it instead of failing at intro.
                            return "_";
                        }
                        visibleNames.add(name);
                        return name;
                    });
                    emitted = renderIntroLine(names);
                }
                lines.push(indent + emitted);
                for (const inline of inlines) {
                    const sub = byLemmaName.get(inline.lemmaName);
                    if (!sub) {
                        throw new Error(`Consistency Check Failed: Inline subgoal '${inline.lemmaName}' has no recorded statement.`);
                    }
                    const subRepr = renderProof(sub, indent + "  ", new Set(visibleNames));
                    lines.push(indent + "{");
                    lines.push(...subRepr.lines);
                    if (subRepr.unproved) {
                        lines.push(indent + "  admit.");
                        unproved = true;
                    }
                    lines.push(indent + "}");
                }
            });
            return { lines, unproved };
        };

        const main = Array.from(this.statements.values()).find(s => s.isMain);
        if (!main) {
            throw new Error("Consistency Check Failed: No main recorded statement found; recording never started.");
        }

        const mainRepr = renderProof(main, "");
        const script = mainRepr.lines;
        if (mainRepr.unproved) {
            script.push("Admitted.");
        } else {
            const lastLine = main.bodyLines[main.bodyLines.length - 1] ?? "";
            const autoCloseMain = !main.proved && main.conclusionLayerId === null && !lastLine.startsWith("exact ");
            if (autoCloseMain) {
                script.push("exact I.");
            }
            script.push("Qed.");
        }
        const scriptText = `Lemma ${main.lemmaName} : ${main.lemmaType}.\n${script.join("\n")}\n`;
        // Data edited after the last proof step cannot affect the script and
        // has no later step to belong to, so drop the trailing batch.
        this.pendingData.clear();
        this.pendingLabels.clear();
        const trace: ProofTrace = {
            version: PROOF_TRACE_VERSION,
            drawingName: this.traceDrawingName ?? this.mainName ?? "",
            usedRuleNames: [...this.usedRuleNames],
            steps: JSON.parse(JSON.stringify(this.traceSteps))
        };
        this.statements.clear();
        this.mainName = null;
        this.sortStore = null;
        this.snapshot = null;
        this.traceDrawingName = null;
        this.traceSteps = [];
        this.pendingData.clear();
        this.pendingLabels.clear();
        return { script: scriptText, trace };
    }
}