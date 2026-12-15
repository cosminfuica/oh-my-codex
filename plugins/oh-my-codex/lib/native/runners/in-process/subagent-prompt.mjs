// Modified for Codex from oh-my-openagent v5.1.118, senpi-task/src/runners/in-process/subagent-prompt.ts (see NOTICE.md).
export function buildSubagentPrompt(input) {
    const lines = [
        `You are running as an OMO worker in Codex${input.agentType ? ` "${input.agentType}"` : ""}.`,
        `Task id: ${input.taskId}.`,
        `Parent session: ${input.parentSessionId}.`,
        `Root session: ${input.rootSessionId}.`,
        `Depth: ${input.depth}.`
    ];
    if (input.instructions && input.instructions.trim().length > 0) {
        lines.push("", "Instructions:", input.instructions.trim());
    }
    lines.push("", "Task:", input.prompt);
    return lines.join("\n");
}
