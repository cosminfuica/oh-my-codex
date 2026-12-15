// OMO v5.1.118, ulw-execute-continuation/index.ts. Adapted for Codex, see NOTICE.md.
export function renderDirective(state) {
    const worktreeBlock = state.worktreePath === null ? "" : `\n- Worktree: \`${state.worktreePath}\` (all edits, tests, and commands run inside this directory)`;
    const nextLabel = state.checklist.nextTaskLabel ?? "none (final gate pending)";
    const finalGateHint = state.checklist.remaining === 0 ? "\nAll top-level checkboxes are complete. Run the Final Verification Wave and mark the boulder work completed." : "";
    return [
        "<omo-senpi-ulw-execute-continuation>",
        "Continue this active execution from the ledger. Respect the latest user request, interruptions and permission boundaries. Stop on a concrete blocker.",
        "",
        "# State",
        "",
        `- Plan: \`${state.planName}\``,
        `- Plan file: \`${state.planPath}\``,
        `- Boulder state: \`${state.boulderPath}\``,
        `- Remaining execution rows: ${state.checklist.remaining} of ${state.checklist.total}`,
        `- [Status: ${state.checklist.completed}/${state.checklist.total}, next: ${nextLabel}]`,
        `- Ledger: \`${state.ledgerPath}\``,
        `- Your session id in boulder.json: ${state.sessionId}`,
        `${worktreeBlock}`,
        "",
        "# What to do this turn",
        "",
        "1. Read the plan file, omo_status for the active run key AND the ledger first: they are the only sources of truth for what remains and what evidence exists; do not trust your memory of prior turns.",
        `2. When the remaining count is \`0\`, skip checkbox execution and perform the Final gate now. Otherwise, continue an existing assignment or claim the first ready row in \`## TODOs\` or \`## Final Verification Wave\`.${finalGateHint}`,
        "3. Apply the checkbox's tier and verify with real-surface evidence. Decompose and dispatch sub-tasks in parallel via Codex agents when safe and permitted.",
        "4. Honor only the delivery mode authorized by the user. Recheck permissions before any external action.",
        "5. After verification, use omo_task to record the evidence and advance the checkbox, and continue.",
        "</omo-senpi-ulw-execute-continuation>"
    ].join("\n");
}
