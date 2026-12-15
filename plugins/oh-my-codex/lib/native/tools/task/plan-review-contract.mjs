// Modified for Codex from oh-my-openagent v5.1.118, senpi-task/src/tools/task/plan-review-contract.ts (see NOTICE.md).
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { EMPTY_SKILL_INVOCATIONS } from "../../agents/invocation-guard.mjs";
import { interactionPolicyForAgent } from "../../agents/interaction-policy.mjs";
const PLAN_PATH_GLOBAL = /[^\s"'`()\[\]]*\.oh-my-codex[\\/]plans[\\/][^\s"'`()\[\]/\\]+\.md/gi;
export const PLAN_REVIEW_DENY_MESSAGE = "plan-reviewer requires exactly one .oh-my-codex/plans/*.md path: include the plan path in the prompt, or touch the plan file in this session first.";
export function extractPlanPaths(text) {
    const seen = new Set();
    const paths = [];
    for (const match of text.matchAll(PLAN_PATH_GLOBAL)){
        const normalized = match[0].replace(/\\/g, "/");
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        paths.push(normalized);
    }
    return paths;
}
export function resolvePlanReviewTarget(callerPrompt, state, cwd) {
    const references = state.planArtifactReferences();
    const explicit = extractPlanPaths(callerPrompt);
    if (explicit.length > 1) {
        return {
            kind: "deny",
            message: `plan-reviewer reviews exactly one plan, but the prompt names ${explicit.length}: ${explicit.join(", ")}. Pass a single .oh-my-codex/plans/*.md path.`
        };
    }
    const only = explicit[0];
    if (only !== undefined) return resolveExplicitPlan(only, references, cwd);
    const mostReferenced = topReference(references);
    if (mostReferenced !== undefined) return {
        kind: "path",
        path: mostReferenced.path
    };
    return {
        kind: "deny",
        message: PLAN_REVIEW_DENY_MESSAGE
    };
}
function resolveExplicitPlan(candidate, references, cwd) {
    const wanted = resolve(cwd, candidate);
    const wantedReal = realPath(wanted);
    const recorded = references.find((reference)=>{
        const recordedPath = resolve(cwd, reference.path);
        return recordedPath === wanted || wantedReal !== undefined && realPath(recordedPath) === wantedReal;
    });
    if (recorded !== undefined) return {
        kind: "path",
        path: recorded.path
    };
    const projectPlans = realPath(resolve(cwd, ".oh-my-codex", "plans"));
    if (wantedReal !== undefined && projectPlans !== undefined && dirname(wantedReal) === projectPlans && isFile(wantedReal)) {
        return {
            kind: "path",
            path: wantedReal
        };
    }
    const shown = isAbsolute(candidate) ? candidate : `${candidate} (resolved against ${cwd})`;
    return {
        kind: "deny",
        message: `plan-reviewer cannot review ${shown}: it is not an existing plan file directly inside this project's .oh-my-codex/plans ` + `directory and no plan touched in this session resolves to it. Pass the path of an existing plan.`
    };
}
function realPath(path) {
    try {
        return realpathSync.native(path);
    } catch  {
        return undefined;
    }
}
function isFile(path) {
    try {
        return statSync(path).isFile();
    } catch  {
        return false;
    }
}
export function buildPlanReviewPrompt(path) {
    return `Review the work plan at ${path} for contradictions and blocking issues.`;
}
export function planReviewContractOutcome(deps, subagentType, callerPrompt, sessionId, cwd) {
    if (interactionPolicyForAgent(subagentType)?.promptContract !== "plan-review") return undefined;
    const state = deps.resolveSkillInvocations?.(sessionId) ?? EMPTY_SKILL_INVOCATIONS;
    const target = resolvePlanReviewTarget(callerPrompt, state, cwd);
    if (target.kind === "deny") return {
        kind: "deny",
        message: target.message
    };
    return {
        kind: "prompt",
        prompt: buildPlanReviewPrompt(target.path)
    };
}
function topReference(references) {
    let top;
    for (const reference of references){
        if (top === undefined || reference.count > top.count || reference.count === top.count && reference.lastTouchedAt > top.lastTouchedAt) {
            top = reference;
        }
    }
    return top;
}
