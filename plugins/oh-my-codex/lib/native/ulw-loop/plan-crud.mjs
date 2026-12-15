// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { aggregateCodexObjectiveForScope, isUlwLoopDone } from "./goal-status.mjs";
import { ulwLoopBriefRelativePath, ulwLoopGoalsRelativePath, ulwLoopLedgerRelativePath } from "./paths.mjs";
import { beforePlanMutation, commit } from "./plan-commit.mjs";
import { appendGoalToPlan, deriveGoalCandidates, makeGoal } from "./plan-goal-factory.mjs";
import { planExists, readUlwLoopPlan, withUlwLoopMutationLock } from "./plan-io.mjs";
import { iso, UlwLoopError } from "./types.mjs";
import { parseValidationBatches } from "./validation-batch.mjs";
export { deriveGoalCandidates, seedDefaultSuccessCriteria } from "./plan-goal-factory.mjs";
function isScheduleEligible(goal) {
    return goal.steeringStatus !== "superseded" && goal.steeringStatus !== "blocked";
}
function clearGoalBlockerFields(goal) {
    for (const key of [
        "blockedReason",
        "blockerSignature",
        "blockerOccurrenceCount",
        "requiredExternalDecision",
        "nonRetriable",
        "failedAt",
        "failureReason"
    ])delete goal[key];
}
export async function createUlwLoopPlan(repoRoot, args, scope, surface = "lazycodex") {
    return withUlwLoopMutationLock(repoRoot, scope, async ()=>{
        let existing;
        if (planExists(repoRoot, scope)) {
            try {
                existing = await readUlwLoopPlan(repoRoot, scope);
            } catch (error) {
                if (!args.force) throw error;
            }
        }
        if (!args.force && existing !== undefined) {
            if (isUlwLoopDone(existing)) throw completedPlanExistsError(scope, surface);
            throw new UlwLoopError(`Refusing to overwrite existing ${ulwLoopGoalsRelativePath(scope)}; pass --force to recreate it.`, "ULW_LOOP_PLAN_EXISTS");
        }
        const now = iso();
        const goals = deriveGoalCandidates(args.brief).map((goal, index)=>makeGoal(goal.title, goal.objective, index, now, {
                surface
            }));
        const plan = {
            version: 1,
            revision: existing?.revision ?? 0,
            ledgerResetRevision: (existing?.revision ?? 0) + 1,
            brief: args.brief.endsWith("\n") ? args.brief : `${args.brief}\n`,
            evidenceLayoutVersion: 2,
            createdAt: now,
            updatedAt: now,
            briefPath: ulwLoopBriefRelativePath(scope),
            goalsPath: ulwLoopGoalsRelativePath(scope),
            ledgerPath: ulwLoopLedgerRelativePath(scope),
            codexGoalMode: args.codexGoalMode ?? "aggregate",
            goals
        };
        const validationBatches = await parseValidationBatches(args.validationBatchesJson, goals);
        if (validationBatches !== undefined) plan.validationBatches = validationBatches;
        if (plan.codexGoalMode === "aggregate") plan.codexObjective = aggregateCodexObjectiveForScope(scope);
        await beforePlanMutation();
        await commit(repoRoot, scope, {
            plan,
            entries: [
                {
                    at: now,
                    kind: "plan_created",
                    message: `${goals.length} goal(s) created`
                }
            ]
        });
        return plan;
    });
}
function completedPlanExistsError(scope, surface) {
    return new UlwLoopError([
        `Existing ulw-loop aggregate is already complete at ${ulwLoopGoalsRelativePath(scope)}.`,
        "Start a new run under a fresh session id (a new Codex thread) or call omo_loop({ operation: 'create-goals', brief, force: true }) to recreate."
    ].join(" "), "ULW_LOOP_PLAN_EXISTS_COMPLETE");
}
export async function addUlwLoopGoal(repoRoot, args, scope, surface = "lazycodex") {
    return withUlwLoopMutationLock(repoRoot, scope, async ()=>{
        const plan = await readUlwLoopPlan(repoRoot, scope);
        const now = iso();
        const goal = appendGoalToPlan(plan, args.title, args.objective, now, {
            surface,
            ...args.successCriteria === undefined ? {} : {
                successCriteria: args.successCriteria
            }
        });
        await commit(repoRoot, scope, {
            plan,
            entries: [
                {
                    at: now,
                    kind: "goal_added",
                    goalId: goal.id,
                    status: goal.status,
                    message: goal.title
                }
            ]
        });
        return {
            plan,
            goal
        };
    });
}
export async function startNextUlwLoop(repoRoot, args = {}, scope) {
    return withUlwLoopMutationLock(repoRoot, scope, async ()=>{
        const plan = await readUlwLoopPlan(repoRoot, scope);
        const now = iso();
        if (plan.aggregateCompletion?.status === "complete") return {
            done: true,
            plan
        };
        const existing = plan.goals.find((goal)=>goal.status === "in_progress" && isScheduleEligible(goal));
        if (existing) return {
            plan,
            goal: existing,
            resumed: true
        };
        const entries = [];
        let next = plan.goals.find((goal)=>goal.status === "pending" && isScheduleEligible(goal));
        if (!next && args.retryFailed) {
            next = plan.goals.find((goal)=>goal.status === "failed" && !goal.nonRetriable && isScheduleEligible(goal));
            if (next) entries.push({
                at: now,
                kind: "goal_retried",
                goalId: next.id,
                status: "pending",
                ...next.failureReason ? {
                    message: next.failureReason
                } : {}
            });
        }
        if (!next) return {
            done: true,
            plan
        };
        next.status = "in_progress";
        next.attempt += 1;
        next.startedAt = now;
        clearGoalBlockerFields(next);
        next.updatedAt = now;
        plan.activeGoalId = next.id;
        plan.updatedAt = now;
        entries.push({
            at: now,
            kind: "goal_started",
            goalId: next.id,
            status: next.status,
            message: `Attempt ${next.attempt}`
        });
        await commit(repoRoot, scope, {
            plan,
            entries
        });
        return {
            plan,
            goal: next,
            resumed: false
        };
    });
}
export function summarizeUlwLoopPlan(plan) {
    const countStatus = (status)=>plan.goals.filter((goal)=>goal.status === status).length;
    const countCriteria = (status)=>plan.goals.reduce((sum, goal)=>sum + goal.successCriteria.filter((criterion)=>criterion.status === status).length, 0);
    return {
        total: plan.goals.length,
        pending: countStatus("pending"),
        in_progress: countStatus("in_progress"),
        complete: countStatus("complete"),
        failed: countStatus("failed"),
        blocked: countStatus("blocked"),
        review_blocked: countStatus("review_blocked"),
        needs_user_decision: countStatus("needs_user_decision"),
        superseded: plan.goals.filter((goal)=>goal.steeringStatus === "superseded").length,
        criteria: {
            total: plan.goals.reduce((sum, goal)=>sum + goal.successCriteria.length, 0),
            pass: countCriteria("pass"),
            pending: countCriteria("pending"),
            fail: countCriteria("fail"),
            blocked: countCriteria("blocked")
        }
    };
}
