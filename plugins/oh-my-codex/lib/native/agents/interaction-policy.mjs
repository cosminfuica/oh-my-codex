// Modified for Codex from oh-my-openagent v5.1.118, senpi-task/src/agents/interaction-policy.ts (see NOTICE.md).
export const AGENT_INTERACTION_POLICIES = {
    "plan-reviewer": {
        oneShot: true,
        promptContract: "plan-review",
        sendDenialReminder: `<system-reminder>
The plan reviewer is a one-shot plan-review specialist. Wait for the result or cancel the reviewer. Sending follow-ups is unavailable in every state.

The harness already replaced the spawn prompt with the canonical plan-review contract: a single .oh-my-codex/plans/*.md path, analyzed for contradictions and blocking issues only. Any other prompt content the caller supplied was discarded before launch.

Appealing to, briefing, or explaining anything to the plan reviewer is strictly forbidden. The reviewer does not accept context, clarifications, or follow-up instructions; it works solely from the plan document.

To get another review round after editing the plan, spawn a NEW plan-reviewer task. Do not attempt to revive or message the completed session.
</system-reminder>`
    }
};
const POLICIES = AGENT_INTERACTION_POLICIES;
export const ONE_SHOT_AGENT_NAMES = new Set(Object.entries(POLICIES).filter(([, policy])=>policy.oneShot).map(([name])=>name));
export function interactionPolicyForAgent(agentName) {
    const trimmed = agentName.trim();
    return Object.hasOwn(POLICIES, trimmed) ? POLICIES[trimmed] : undefined;
}
