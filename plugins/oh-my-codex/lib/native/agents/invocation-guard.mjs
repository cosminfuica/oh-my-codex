// Modified for Codex from oh-my-openagent v5.1.118, senpi-task/src/agents/invocation-guard.ts (see NOTICE.md).
export const AGENT_INVOCATION_CONDITIONS = {
    "plan-consultant": {
        requiresSkills: [
            "ulw-plan"
        ],
        requiresPlanArtifact: true,
        forbidsSkills: [
            "ulw-execute"
        ]
    },
    "plan-reviewer": {
        requiresSkills: [
            "ulw-plan"
        ],
        requiresPlanArtifact: true,
        forbidsSkills: [
            "ulw-execute"
        ]
    }
};
const CONDITIONS = AGENT_INVOCATION_CONDITIONS;
export const PLAN_GATED_AGENT_NAMES = new Set(Object.keys(AGENT_INVOCATION_CONDITIONS));
export const EMPTY_SKILL_INVOCATIONS = {
    hasInvoked: ()=>false,
    hasUserRequested: ()=>false,
    hasPlanArtifact: ()=>false,
    planArtifactReferences: ()=>[]
};
export function invocationConditionForAgent(agentName) {
    return CONDITIONS[agentName];
}
export function evaluateInvocationGuard(agentName, state) {
    const condition = invocationConditionForAgent(agentName);
    if (condition === undefined) return {
        kind: "allow"
    };
    const violated = condition.forbidsSkills.find((skill)=>state.hasInvoked(skill));
    if (violated !== undefined) {
        return {
            kind: "deny",
            message: `Agent "${agentName}" is plan-gated and cannot be spawned: the ${violated} skill was already invoked in this session, ` + `so plan review is no longer available. Continue the work directly or choose another agent.`
        };
    }
    const missing = condition.requiresSkills.filter((skill)=>!state.hasUserRequested(skill));
    if (missing.length > 0) {
        const names = missing.join(", ");
        return {
            kind: "deny",
            message: `Agent "${agentName}" is plan-gated: it is available only after the user explicitly requests the ${names} ` + `workflow in this session, and no such request was made. Do not attempt to unlock this gate yourself - retrying ` + `this spawn will keep failing. Continue without plan review (self-review instead), or ask the user to start the ` + `workflow themselves by running $oh-my-codex:${names} or by asking for a plan in their own words.`
        };
    }
    if (condition.requiresPlanArtifact && !state.hasPlanArtifact()) {
        return {
            kind: "deny",
            message: `Agent "${agentName}" is plan-gated: no plan artifact (.oh-my-codex/plans/*.md) was touched in this session, so there is no ` + `plan to review yet. Complete the ${condition.requiresSkills.join(", ")} workflow so it produces a plan file, then retry.`
        };
    }
    return {
        kind: "allow"
    };
}
