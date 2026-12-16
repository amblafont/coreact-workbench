import { DrawingStore, applyFirstOrderRule, applySecondOrderRule, generateFirstOrderReverseRules, getFirstOrderStatementChildLayer, reverseRuleEntryName } from "./index.svelte.ts";
import type { Artefact, Drawing, RuleApplication, SortStore } from "./index.svelte.ts";
import { createChainPath } from "./core/chainPaths";
import { RocqRecorder } from "./rocq_recording.svelte.ts";
import { drawingExportNames, fieldNameSnapshot, planFieldRenames } from "./rocq_export";
import { isSafeDataField, proofTracesEqual } from "./proof_trace.ts";
import type { ProofTrace } from "./proof_trace.ts";

export interface ProofTraceReplayResult {
    script: string;
    /** The proof attached to the drawing that carries the trace, if any. */
    expectedScript: string | null;
    matchesRecorded: boolean;
    /** Number of recorder steps replayed. */
    stepCount: number;
    /** The reconstructed drawing, including replayed data changes. */
    hostDrawing: Drawing;
}

function findTraceHost(trace: ProofTrace, drawings: DrawingStore): Drawing {
    const named = drawings.getDrawing(trace.drawingName);
    if (named && proofTracesEqual(named.drawing.proofTrace, trace)) {
        return named.drawing;
    }
    const match = drawings.getAllDrawings().find(entry => proofTracesEqual(entry.drawing.proofTrace, trace));
    if (!match) {
        throw new Error(`Consistency Check Failed: No drawing carries the trace for '${trace.drawingName}'.`);
    }
    return match.drawing;
}

function requireHost(hosts: Map<string, Drawing>, name: string, stepIndex: number): Drawing {
    const host = hosts.get(name);
    if (!host) {
        throw new Error(`Replay step ${stepIndex + 1}: drawing '${name}' has not been reconstructed yet.`);
    }
    return host;
}

function requireArtefact(drawing: Drawing, id: string, stepIndex: number, what: string): Artefact {
    const artefact = drawing.getArtefactById(id);
    if (!artefact) {
        throw new Error(`Replay step ${stepIndex + 1}: ${what} artefact '${id}' is missing from the reconstructed drawing.`);
    }
    return artefact;
}

function isRootLayer(drawing: Drawing, layerId: string): boolean {
    return layerId === "root" || drawing.getLayer(layerId)?.parentId === null;
}

function artefactLabel(artefact: Artefact): string | null {
    return typeof artefact.data.label === "string" ? artefact.data.label : null;
}

function createdIds(created: Map<Artefact, Artefact> | undefined): Record<string, string> {
    const ids: Record<string, string> = {};
    if (created) {
        for (const [source, target] of created) {
            ids[source.id] = target.id;
        }
    }
    return ids;
}

function assertCreatedIds(
    actual: Map<Artefact, Artefact> | undefined,
    expected: Record<string, string>,
    stepIndex: number,
    what: string
): void {
    const actualIds = createdIds(actual);
    const expectedEntries = Object.entries(expected);
    const matches = expectedEntries.length === Object.keys(actualIds).length &&
        expectedEntries.every(([sourceId, targetId]) => actualIds[sourceId] === targetId);
    if (!matches) {
        throw new Error(
            `Replay step ${stepIndex + 1}: created artefact ids for ${what} do not match the trace ` +
            `(expected ${JSON.stringify(expected)}, got ${JSON.stringify(actualIds)}).`
        );
    }
}

/**
 * Re-run Rocq script generation from a recorded proof trace.
 *
 * The rule carrying the trace is the start-of-recording snapshot, so it is
 * cloned into a working drawing and every recorded move is applied again before
 * being handed to a fresh `RocqRecorder`. Rule matching is not re-run: the
 * recorded match is rebuilt from artefact ids.
 */
export function replayRocqProofTrace(
    trace: ProofTrace,
    drawings: DrawingStore,
    sortStore: SortStore
): ProofTraceReplayResult {
    const source = findTraceHost(trace, drawings);
    const expectedScript = source.rocqProof;
    const host = DrawingStore.cloneDrawing(source, sortStore);
    host.setIsRule(false);
    host.setRocqProof(null);
    host.setProofTrace(null);

    const hosts = new Map<string, Drawing>();
    hosts.set(trace.drawingName, host);

    const recorder = new RocqRecorder();
    recorder.start(host, trace.drawingName, sortStore);

    trace.steps.forEach((step, index) => {
        switch (step.kind) {
            case "ruleApply": {
                let rule = drawings.resolveRuleInstanceByName(step.ruleName, sortStore);
                if (!rule) {
                    throw new Error(
                        `Replay step ${index + 1}: rule '${step.ruleName}' is missing from the archive.`
                    );
                }
                // The recorded/exported name: the rule's own name, or the
                // reverse rule's display name when this step applied a
                // reverse rule regenerated on demand (see `reverseOf` below).
                let recordedName = step.ruleName;
                let reverseOf: { ruleName: string; premiseName: string } | undefined;
                if (step.reversePremiseName !== undefined) {
                    const reverseResults = generateFirstOrderReverseRules(rule);
                    const match = reverseResults.find(r => r.premiseName === step.reversePremiseName);
                    if (!match) {
                        throw new Error(
                            `Replay step ${index + 1}: rule '${step.ruleName}' no longer has a reverse rule ` +
                            `for premise '${step.reversePremiseName}'.`
                        );
                    }
                    rule = match.drawing;
                    recordedName = reverseRuleEntryName(step.ruleName, step.reversePremiseName);
                    reverseOf = { ruleName: step.ruleName, premiseName: step.reversePremiseName };
                }
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                const matched = new Map<Artefact, Artefact>();
                for (const [ruleId, hostId] of Object.entries(step.matched)) {
                    const ruleArt = requireArtefact(rule, ruleId, index, "rule");
                    if (Array.isArray(hostId)) {
                        const elements = hostId.map(id => requireArtefact(hostDrawing, id, index, "host"));
                        const sortDef = sortStore.getSort(ruleArt.sortName);
                        if (!sortDef?.chain) {
                            throw new Error(`Replay step ${index + 1}: rule artefact '${ruleId}' is not of chain sort, but trace provided list of IDs.`);
                        }
                        matched.set(ruleArt, createChainPath(elements, sortDef.chain));
                    } else {
                        matched.set(
                            ruleArt,
                            requireArtefact(hostDrawing, hostId, index, "host")
                        );
                    }
                }
                const application: RuleApplication = {
                    matchedArtefacts: matched,
                    hostArtefacts: new Set(matched.values())
                };
                if (step.derived.length === 0) {
                    const result = applyFirstOrderRule(rule, hostDrawing, application);
                    assertCreatedIds(
                        result.created,
                        step.created,
                        index,
                        `rule '${step.ruleName}' in '${step.hostActiveName}'`
                    );
                    recorder.recordRuleApply(
                        rule,
                        recordedName,
                        application,
                        hostDrawing,
                        { artefacts: result.artefacts, created: result.created },
                        step.hostActiveName,
                        sortStore,
                        reverseOf
                    );
                } else {
                    const result = applySecondOrderRule(rule, hostDrawing, application, {
                        hostName: step.hostActiveName,
                        ruleName: recordedName
                    });
                    assertCreatedIds(
                        result.hostCreated,
                        step.created,
                        index,
                        `rule '${step.ruleName}' in '${step.hostActiveName}'`
                    );
                    if (step.derived.length !== result.derivedRules.length) {
                        throw new Error(
                            `Replay step ${index + 1}: rule '${step.ruleName}' created ` +
                            `${result.derivedRules.length} derived drawing(s), trace expected ${step.derived.length}.`
                        );
                    }
                    result.derivedRules.forEach((derived, i) => {
                        const tracedDerived = step.derived[i];
                        hosts.set(tracedDerived.name, derived.drawing);
                        if (tracedDerived.created) {
                            assertCreatedIds(
                                derived.created,
                                tracedDerived.created,
                                index,
                                `derived drawing '${tracedDerived.name}'`
                            );
                        }
                    });
                    recorder.recordRuleApply(
                        rule,
                        recordedName,
                        application,
                        hostDrawing,
                        {
                            artefacts: result.hostArtefacts,
                            created: result.hostCreated,
                            derivedNames: step.derived.map(derived => derived.name),
                            derived: result.derivedRules
                        },
                        step.hostActiveName,
                        sortStore,
                        reverseOf
                    );
                }
                break;
            }
            case "duplicate": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                const original = requireArtefact(hostDrawing, step.originalId, index, "original");
                const dependencies: Record<string, Artefact> = {};
                for (const [key, id] of Object.entries(step.dependencies)) {
                    if (Array.isArray(id)) {
                        const elements = id.map(elId => requireArtefact(hostDrawing, elId, index, `dependency '${key}' element`));
                        const sortDef = sortStore.getSort(original.sortName);
                        const depSortName = sortDef?.dependencies[key];
                        const depSortDef = depSortName ? sortStore.getSort(depSortName) : undefined;
                        if (!depSortDef?.chain) {
                            throw new Error(`Replay step ${index + 1}: dependency '${key}' is not of chain sort, but trace provided list of IDs.`);
                        }
                        dependencies[key] = createChainPath(elements, depSortDef.chain);
                    } else {
                        dependencies[key] = requireArtefact(hostDrawing, id, index, `dependency '${key}'`);
                    }
                }
                const result = hostDrawing.duplicateArtefact(
                    original,
                    dependencies,
                    JSON.parse(JSON.stringify(step.data)),
                    step.layerId
                );
                if (result.artefact.id !== step.createdId) {
                    throw new Error(
                        `Replay step ${index + 1}: duplicate created '${result.artefact.id}', trace expected '${step.createdId}'.`
                    );
                }
                recorder.recordDuplicate(
                    hostDrawing,
                    original,
                    result.artefact,
                    step.hostActiveName,
                    sortStore
                );
                break;
            }
            case "merge": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                const first = requireArtefact(hostDrawing, step.firstId, index, "first merge");
                const second = requireArtefact(hostDrawing, step.secondId, index, "second merge");
                const before = fieldNameSnapshot(
                    drawingExportNames(hostDrawing, step.hostActiveName, sortStore)
                );
                hostDrawing.mergeArtefacts(first, second);
                recorder.recordMerge(step.firstId, step.secondId, step.hostActiveName);
                const after = fieldNameSnapshot(
                    drawingExportNames(hostDrawing, step.hostActiveName, sortStore)
                );
                for (const rename of planFieldRenames(before, after, step.firstId)) {
                    recorder.recordRename(rename.from, rename.to, step.hostActiveName);
                }
                break;
            }
            case "dataChange": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                let before: ReturnType<typeof fieldNameSnapshot> | null = null;
                const rootLabelEdits: Array<{ artefactId: string; oldLabel: string | null; newLabel: string | null }> = [];
                for (const [artefactId, fields] of Object.entries(step.changes)) {
                    const artefact = requireArtefact(hostDrawing, artefactId, index, "data change");
                    for (const [field, value] of Object.entries(fields)) {
                        if (!isSafeDataField(field)) {
                            throw new Error(`Replay step ${index + 1}: unsafe data field '${field}'.`);
                        }
                        if (field === "label" && isRootLayer(hostDrawing, artefact.layerId)) {
                            if (!before) {
                                before = fieldNameSnapshot(
                                    drawingExportNames(hostDrawing, step.hostActiveName, sortStore)
                                );
                            }
                            rootLabelEdits.push({
                                artefactId,
                                oldLabel: artefactLabel(artefact),
                                newLabel: value === null || typeof value === "string" ? value : null
                            });
                        }
                        if (value === null) {
                            delete artefact.data[field];
                        } else {
                            artefact.data[field] = Array.isArray(value) ? [...value] as [number, number] : value;
                        }
                    }
                }
                if (before) {
                    const after = fieldNameSnapshot(
                        drawingExportNames(hostDrawing, step.hostActiveName, sortStore)
                    );
                    for (const edit of rootLabelEdits) {
                        recorder.recordLabelChange(
                            step.hostActiveName,
                            edit.artefactId,
                            edit.oldLabel,
                            edit.newLabel,
                            before,
                            after
                        );
                    }
                }
                break;
            }
            case "prove": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                let match: Map<Artefact, Artefact> | null = null;
                if (step.match) {
                    match = new Map();
                    for (const [liveId, parentId] of Object.entries(step.match)) {
                        const concArt = requireArtefact(hostDrawing, liveId, index, "conclusion");
                        if (Array.isArray(parentId)) {
                            const elements = parentId.map(id => requireArtefact(hostDrawing, id, index, "matched parent element"));
                            const sortDef = sortStore.getSort(concArt.sortName);
                            if (!sortDef?.chain) {
                                throw new Error(`Replay step ${index + 1}: conclusion artefact '${liveId}' is not of chain sort, but trace provided list of IDs.`);
                            }
                            match.set(concArt, createChainPath(elements, sortDef.chain));
                        } else {
                            match.set(
                                concArt,
                                requireArtefact(hostDrawing, parentId, index, "matched parent")
                            );
                        }
                    }
                }
                const conclusionLayerId = getFirstOrderStatementChildLayer(hostDrawing)?.id ?? null;
                if (!recorder.recordProveSuccess(hostDrawing, conclusionLayerId, match, step.hostActiveName)) {
                    throw new Error(`Replay step ${index + 1}: the recorded proof step did not close the goal.`);
                }
                break;
            }
        }
    });

    const { script } = recorder.stopWithProofTrace();
    return {
        script,
        expectedScript,
        matchesRecorded: expectedScript !== null && script === expectedScript,
        stepCount: trace.steps.length,
        hostDrawing: host
    };
}
