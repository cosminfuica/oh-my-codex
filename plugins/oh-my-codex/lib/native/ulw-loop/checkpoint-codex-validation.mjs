// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { CodexGoalSnapshotError, formatCodexGoalReconciliation, readCodexGoalSnapshotInput, reconcileCodexGoalSnapshot } from "./codex-goal-snapshot.mjs";
import { acknowledgedDriverObjectives } from "./driver-objective-ack.mjs";
import { codexGoalMode, compatibleCodexObjectives, expectedCodexObjective } from "./goal-status.mjs";
import { UlwLoopError } from "./types.mjs";
export async function validateCheckpointCodexGoal(input) {
    const snapshot = await readCodexGoalSnapshotInput(input.raw, input.repoRoot);
    const expected = expectedCodexObjective(input.plan, input.goal);
    const reconciliation = reconcileCodexGoalSnapshot(snapshot, {
        expectedObjective: expected,
        acknowledgedObjectives: acknowledgedDriverObjectives(input.plan),
        ...codexGoalMode(input.plan) === "aggregate" ? {
            acceptedObjectives: compatibleCodexObjectives(input.plan)
        } : {}
    });
    if (!reconciliation.ok) throw new CodexGoalSnapshotError(formatCodexGoalReconciliation(reconciliation));
    return {
        raw: snapshot?.raw,
        nextActions: reconciliation.nextActions,
        warnings: reconciliation.warnings,
        ...reconciliation.unacknowledgedObjective === undefined ? {} : {
            unacknowledgedObjective: reconciliation.unacknowledgedObjective
        }
    };
}
export function combineCheckpointValidationErrors(codexError, gateError) {
    return new UlwLoopError(`${codexError.message}\n${gateError.message}`, "ULW_LOOP_QUALITY_GATE_INVALID", {
        details: {
            ...codexError.details ?? {},
            ...gateError.details ?? {}
        }
    });
}
