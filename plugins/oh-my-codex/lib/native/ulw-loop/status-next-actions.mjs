// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { hasAllCriteriaPass, isFinalRunCompletionCandidate } from "./goal-status.mjs";
import { createGoalsAction } from "./plan-missing-recovery.mjs";
export function statusNextActions(plan, surface = "lazycodex") {
    const actions = [];
    const active = plan.goals.find((goal)=>goal.id === plan.activeGoalId);
    if (plan.goals.length === 0) actions.push(`No goals yet: bootstrap with \`${createGoalsAction(surface)}\`.`);
    else if (active !== undefined) actions.push(...activeGoalActions(plan, active, surface));
    for (const goal of plan.goals.filter((candidate)=>candidate.status === "review_blocked"))actions.push(`${goal.id} is review_blocked: capture the reviewer verdict with \`omo_loop({ operation: "record-review-blockers", goalId: "${goal.id}", title: "<title>", objective: "<objective>", evidence: "<verdict>" })\`.`);
    if (plan.evidenceLayoutVersion !== 2 || active === undefined) actions.push("plan is evidence-layout v1; artifacts go under .oh-my-codex/evidence/");
    return actions;
}
function activeGoalActions(plan, active, surface) {
    const unresolved = active.successCriteria.filter((criterion)=>criterion.status !== "pass");
    if (unresolved.length > 0) return [
        `${active.id} has ${unresolved.length} unresolved criterion(s) (${unresolved.map((criterion)=>criterion.id).join(", ")}): record proof with \`omo_loop({ operation: "record-evidence", goalId: "${active.id}", criterionId: "<id>", status: "pass", evidence: "<observable proof>" })\`.`
    ];
    if (hasAllCriteriaPass(active) && isFinalRunCompletionCandidate(plan, active)) return [
        `${active.id} passes every criterion and is the final story: before closing any driver goal, call \`omo_loop({ operation: "checkpoint", goalId: "${active.id}", printTemplate: true })\` to build the final quality gate. Use omo_loop({ operation: "status" }).result.currentAttemptDir for all quality-gate artifacts.`
    ];
    return [
        `${active.id} passes every criterion: close it with \`omo_loop({ operation: "checkpoint", goalId: "${active.id}", status: "complete", evidence: "<proof>" })\`. Put quality-gate artifacts under omo_loop({ operation: "status" }).result.currentAttemptDir.`
    ];
}
