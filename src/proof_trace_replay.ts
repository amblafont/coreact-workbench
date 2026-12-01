import { DrawingStore, applyFirstOrderRule, applySecondOrderRule } from "./index.svelte.ts";
import type { Artefact, Drawing, RuleApplication, SortStore } from "./index.svelte.ts";
import { RocqRecorder } from "./rocq_recording.svelte.ts";
import { proofTracesEqual } from "./proof_trace.ts";
import type { ProofTrace } from "./proof_trace.ts";

export interface ProofTraceReplayResult {
    script: string;
    /** The proof attached to the drawing that carries the trace, if any. */
    expectedScript: string | null;
    matchesRecorded: boolean;
    /** Number of recorder steps replayed. */
    stepCount: number;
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
                const ruleEntry = drawings.getDrawing(step.ruleName);
                if (!ruleEntry) {
                    throw new Error(
                        `Replay step ${index + 1}: rule '${step.ruleName}' is missing from the archive.`
                    );
                }
                const rule = ruleEntry.drawing;
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                const matched = new Map<Artefact, Artefact>();
                for (const [ruleId, hostId] of step.matched) {
                    matched.set(
                        requireArtefact(rule, ruleId, index, "rule"),
                        requireArtefact(hostDrawing, hostId, index, "host")
                    );
                }
                const application: RuleApplication = {
                    matchedArtefacts: matched,
                    hostArtefacts: new Set(matched.values())
                };
                if (step.order === "first") {
                    const result = applyFirstOrderRule(rule, hostDrawing, application);
                    recorder.recordRuleApply(
                        rule,
                        step.ruleName,
                        application,
                        hostDrawing,
                        { artefacts: result.artefacts, created: result.created },
                        step.hostActiveName,
                        sortStore,
                        "first"
                    );
                } else {
                    const result = applySecondOrderRule(rule, hostDrawing, application, {
                        hostName: step.hostActiveName,
                        ruleName: step.ruleName
                    });
                    result.derivedRules.forEach((derived, i) => {
                        const name = step.derivedNames[i] ?? derived.name;
                        hosts.set(name, derived.drawing);
                    });
                    recorder.recordRuleApply(
                        rule,
                        step.ruleName,
                        application,
                        hostDrawing,
                        {
                            artefacts: result.hostArtefacts,
                            created: result.hostCreated,
                            derivedNames: step.derivedNames,
                            derived: result.derivedRules
                        },
                        step.hostActiveName,
                        sortStore,
                        "second"
                    );
                }
                break;
            }
            case "rename": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                if (step.artefactId !== undefined) {
                    const artefact = requireArtefact(hostDrawing, step.artefactId, index, "renamed");
                    if (step.newLabel === null) {
                        delete artefact.data.label;
                    } else if (step.newLabel !== undefined) {
                        artefact.data.label = step.newLabel;
                    }
                }
                recorder.recordRename(step.oldFieldName, step.newFieldName, step.hostActiveName);
                break;
            }
            case "duplicate": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                const original = requireArtefact(hostDrawing, step.originalId, index, "original");
                const dependencies: Record<string, Artefact> = {};
                for (const [key, id] of Object.entries(step.dependencies)) {
                    dependencies[key] = requireArtefact(hostDrawing, id, index, `dependency '${key}'`);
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
                hostDrawing.mergeArtefacts(first, second);
                recorder.recordMerge(step.firstId, step.secondId, step.hostActiveName);
                break;
            }
            case "prove": {
                const hostDrawing = requireHost(hosts, step.hostActiveName, index);
                let match: Map<Artefact, Artefact> | null = null;
                if (step.match) {
                    match = new Map();
                    for (const [liveId, parentId] of step.match) {
                        match.set(
                            requireArtefact(hostDrawing, liveId, index, "conclusion"),
                            requireArtefact(hostDrawing, parentId, index, "matched parent")
                        );
                    }
                }
                if (!recorder.recordProveSuccess(hostDrawing, step.layerId, match, step.hostActiveName)) {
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
        stepCount: trace.steps.length
    };
}
