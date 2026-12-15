// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { UlwLoopError } from "./runtime.mjs";
export function createGoalsAction(surface) {
    return 'omo_loop({ operation: "create-goals", brief: "<brief>" })';
}
export function planMissingRecovery(existingSessionIds, surface = "lazycodex") {
    const lines = [
        `Recovery: bootstrap the plan with \`${createGoalsAction(surface)}\`.`
    ];
    if (existingSessionIds.length === 0) return {
        message: lines.join("\n")
    };
    lines.push(`Existing ulw-loop session ids under .oh-my-codex/ulw-loop/: ${existingSessionIds.join(", ")}. The SDK is bound to the current session; resume the owning session to target its plan.`);
    return {
        message: lines.join("\n"),
        details: {
            existingSessionIds
        }
    };
}
export function planMissingError(planPath, existingSessionIds, surface = "lazycodex") {
    const recovery = planMissingRecovery(existingSessionIds, surface);
    return new UlwLoopError(`No ulw-loop plan found at ${planPath}.\n${recovery.message}`, "ULW_LOOP_PLAN_MISSING", {
        ...recovery.details === undefined ? {} : {
            details: recovery.details
        }
    });
}
