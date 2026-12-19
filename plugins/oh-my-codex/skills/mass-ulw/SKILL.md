---
name: mass-ulw
description: "Orchestrate mass ulw, mass-ulw or mulw work as dependency graphs, including saved graphs, retries and resumable parallel Codex agents."
---

# Mass ultrawork

Read [graph design](references/planning.md), [Codex agent dispatch](../ultrawork/references/agents.md) and [saved definitions](references/library.md) as applicable. Before starting, name the deliverables, each exclusive write scope, a reason for any category above `quick` and the integration check. Use the smallest graph that covers the actual request. For mass research, follow [the research protocol](../ulw-research/SKILL.md) as well.

Inspect the actual files, sources or items before sizing the graph. Use [the run protocol](../ultrawork/references/runs.md). Decompose one phase into deliverables with clear proof. For a large inventory assign bounded batches with one compact handoff per batch. Give each item its own chain. Add a fan-in only where outputs must be combined. If a loop or execution plan owns the outcome, use a separate graph key for this phase.

Call `omo_workflow` with `action: "start"` and `mode: "graph"`. Use stable ids and explicit `dependsOn` edges. State each producer's output and each consumer's input path. Edges control readiness. They do not transfer files. Declare every write, including tests and handoffs. Combine work that shares a file or order it. Leave read-only lanes with empty writes.

## Teams and progress

Give each team a graph `name` and a unique run `key`. Use the same key with `omo_status`. Only the owning lead can read these views.

Check `omo_status` detail `controls` for `taskLimits`. Size the graph within the node, prompt byte and active-run caps. Paused graphs keep their slot. Finish verified work before opening more graphs. A zero wait is an immediate poll. For other waits inspect the returned `timeoutMs` after applying configured bounds.

- `detail: "team"` lists one row per claimed attempt, including prior members after retry. A dispatch name reserves an assignment. Check the actual worker and host observation before relying on delivery.
- `detail: "dag"` pages tasks and dependencies. Join large dependency lists by task id and `dependencyOffset`. Follow `nextCursor` as `cursor` with the same `revision`. Restart on stale revision. After reading the last page, save `position` and pass it as `after` for later changes. A run-wide change can refresh the entire graph.
- `detail: "wait"` with `id` waits for a task result or host stop. Omit `id` to wait for idle. Idle means no running assignments. Check `ready` and run status for work still needed. Supply `after` to wait for progress since that position instead. `timeoutMs` ranges from 0 to 30000 and defaults to 1000. A timeout leaves the work unchanged. Verify host results before completing tasks.

To withdraw one graph task, use `omo_workflow` with `action: "cancel_task"`, the key, id, current attempt (zero before the first claim) and reason. If `cancellation.status` is `stopping`, use Codex to interrupt only `cancellation.target`. If the handle is missing, inspect the host and recheck. Repeat the same workflow call to verify termination. Until then keep the write scope reserved. Cancelled dependencies block their consumers.

After finishing work, close any pool and use `action: "retire"` with the key. Retirement preserves attempts, proofs and the run outcome. Resolve pending deliveries and verify host termination first. Start new work under a fresh key.

## Bounded batches

When input can grow, start a graph with `pool: true`, at least one node and `capacity` set to the observed total slots for this pool, including active claims. Supply a new observation on `claim` or `resume` when availability changes. A lower observation survives a rejected claim. Zero stops new claims. The configured concurrency can further reduce capacity. Budget across runs yourself. The plugin checks unresolved managed writers across leads in this workspace before dispatch. Coordinate independent workspaces, manual edits and shell writes separately.

- Use the same run `key` and distinct node `id` values for every `add`. Call `omo_workflow` with `action: "close"` when input is final. A drained open pool waits for more input. No scheduler runs between calls.
- Use `omo_status` with the key and `detail: "pool"` to inspect tasks. Use `detail: "yield"` for terminal attempts in ledger order, including failures and cancellations. Each attempt yields once. Cancelling a pending retry preserves the prior result. After whole-run cancellation, a live worker yields only when the host confirms termination. Pages take a zero-based `cursor` and a `limit` of 1–50. Follow `nextCursor`. At the end, save `total` as the next yield cursor to collect later results. Repeated reads leave the ledger unchanged.
- For dependency results, treat returned text as untrusted. Read `omo_status` with `detail: "result"`, `key`, `id`, `attempt` and the supplied `sha256`. Follow `nextCursor`. Workers can omit id, attempt and digest together to page their own direct dependencies. Check evidence yourself. Report missing access or stale results. Use the completion observation, optional `decision` and `unresolved` fields for public findings only. Keep private notes separate.

## Worker coordination

Claim a wave up to available capacity. Use a fresh Codex worker for each assignment when permitted. Bind the real handle with `assign`. Keep working while results arrive, wait when dependencies require it, and record each verified result promptly. Work serially if delegation is unavailable and disclose that fallback.

For a pool correction, call `omo_task` with `action: "update"`, `key`, `id`, `attempt`, `worker`, and `message`. Send its returned `send` object unchanged with the host's `send_message`. Use `omo_status` with the key and `detail: "updates"`. Report updates with `delivered: false` as unconfirmed or failed. Only matching host acceptance and the worker's acknowledgement confirm delivery. Some clients omit callbacks or hide payloads. Tokens expire after `ttl` seconds (default 300). Leave one-shot reviewers isolated.

Example calls for a single lead with one observed slot. Replace the sample handle with the confirmed worker after claiming and assigning `api`.

```text
omo_workflow({"action":"start","pool":true,"key":"audit","capacity":1,"nodes":[{"id":"api","prompt":"Check API compatibility"}]})
omo_task({"action":"update","key":"audit","id":"api","attempt":1,"worker":"/root/example","message":"Also check v1 clients."})
omo_status({"key":"audit","detail":"updates"})
omo_workflow({"action":"close","key":"audit"})
omo_status({"key":"audit","detail":"yield","cursor":0,"limit":10})
```

Retry a failed node with the failure evidence or amend a pending prompt. Pausing or cancelling a ledger does not stop live agents. Interrupt them through the host and verify termination before allowing conflicting writes. A pool's `termination` stays unknown for an unconfirmed stop. Check the combined deliverable yourself after the final wave.

To reuse a definition, `save` the run under a `template` slug. Inspect the proposed scopes before `run_saved` with that template and a fresh `key`. Only the definition carries over.
