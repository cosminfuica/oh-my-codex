---
name: mass-ulw
description: "Orchestrate mass ulw, mass-ulw or mulw work as dependency graphs, including saved graphs, retries and resumable parallel Codex agents."
---

# Mass ultrawork

Read [graph design](references/planning.md), [Codex agent dispatch](../ultrawork/references/agents.md) and [saved definitions](references/library.md) as applicable. Before starting, name the deliverables, each exclusive write scope, a reason for any category above `quick` and the integration check. Use the smallest graph that covers the actual request. For mass research, follow [the research protocol](../ulw-research/SKILL.md) as well.

Inspect the actual files, sources or items before sizing the graph. Use [the run protocol](../ultrawork/references/runs.md). Decompose one phase into deliverables with clear proof. For a large inventory assign bounded batches with one compact handoff per batch. Give each item its own chain. Add a fan-in only where outputs must be combined. If a loop or execution plan owns the outcome, use a separate graph key for this phase.

Call `omo_workflow` with `action: "start"` and `mode: "graph"`. Use stable ids and explicit `dependsOn` edges. State each producer's output and each consumer's input path. Edges control readiness. They do not transfer files. Declare every write, including tests and handoffs. Combine work that shares a file or order it. Leave read-only lanes with empty writes.

Claim a wave up to available capacity. Use Codex's native subagent tools when permitted, one child per independent assignment. Use `assign` with the real worker id. Send corrections through the host's messaging tool. Keep working while results arrive, wait when dependencies require it, and record each verified result promptly so its consumers can start. Work the graph serially if delegation is unavailable and disclose that fallback.

Retry the failed node with the failure evidence, amend pending prompts when input changes, or add missing nodes before the run closes. Confirm stopped workers before retrying active tasks. Pausing or cancelling a ledger does not stop live agents. Check the combined deliverable yourself after the final wave.

To reuse a definition, `save` the run under a `template` slug. Inspect the proposed scopes before `run_saved` with that template and a fresh `key`. Only the definition carries over.
