---
name: ulw-loop
description: "Drive an explicit ulw-loop or durable goal loop through ordered checkpoints, retries, evidence and recovery after interruption."
---

# Ultrawork loop

Use the Native goal toolkit through `omo_loop`. It owns this thread's brief, goals, evidence, steering and ledger. Do not start a parallel checklist run or a second notepad for the same objective. The lead makes all toolkit calls.

## Start and recover

Read [goal design](references/define-goal.md) before registering a new loop. Use [the full workflow](references/full-workflow.md) for decomposition, real-surface QA, review, steering and stopping. Discover `oh_my_codex` tools by their short names. The full operation help is `{"operation":"help"}`. Supply fields alongside `operation`. Inspect `ok`, `result`, `nextActions`, `warnings` and any `error.code` after every call.

1. Call `{"operation":"status"}`. Resume matching work. For a missing plan use `{"operation":"create-goals","brief":"- Deliver the requested behavior through its real entry point\n- Check backward compatibility and document the new behavior"}` with the user's real brief, one bullet per coherent goal. Default to one aggregate. A completed plan needs a fresh thread for unrelated work. Do not overwrite it with `force` without explicit approval.
2. If available, inspect the host goal via `get_goal`. A different active objective blocks this run. Use `create_goal` with the returned objective only if missing. Otherwise the toolkit holds the goal. Pass `codexGoalJson` only for a real snapshot, never a fabricated driver. Keep the live `update_plan` synchronized with the work, one step in progress.
3. After compaction inspect `.oh-my-codex/ulw-loop/<thread>/{brief.md,goals.json,ledger.jsonl}` and `status` before continuing. State is thread-bound. Never pass a session id, edit state by hand, or copy another thread's plan into the current one. Use the same thread for recovery.

## Work one goal at a time

Call `{"operation":"complete-goals"}` to acquire or resume a goal. Despite the name this does not certify completion. Read its handoff. Get criteria with `{"operation":"criteria","goalId":"G001"}`. Replace all placeholder criteria with testable scenarios before execution. Use ids from the result. For example, after reproducing the actual bug, send this shape.

```json
{"operation":"steer","kind":"revise_criterion","source":"finding","goalId":"G001","criterionId":"C001","scenario":"Run the CLI on quoted.csv and assert the comma stays in one field","expectedEvidence":"Captured CLI output independently parsed into three fields","evidence":"Baseline split a quoted field into two","rationale":"Exercises the reported failure"}
```

Size each goal, plan the proof and name an artifact for every criterion. Record the reasoning behind the tier, dependencies, hypotheses and course corrections through `steer` with `kind:"annotate_ledger"`. Use `add-goal` with `title`, `objective` and concrete `successCriteria` for new in-scope goals. Keep previous findings after a steering change.

For a cohesive unit work in the lead. When permitted use [Codex agents](../ultrawork/references/agents.md) for independent work and [mass-ulw](../mass-ulw/SKILL.md) for dependency graphs. Assign disjoint writes. Coordinate overlapping substantial units only when the time saved justifies it. Use isolated worktrees when authorized and appropriate, integrate each verified unit, and resolve conflicts in the lead. Preserve unrelated edits and user permissions.

Get `currentAttemptDir` from `status`. Exercise the real interface, clean up owned resources with a read-back and record observations immediately.

```json
{"operation":"record-evidence","goalId":"G001","criterionId":"C001","status":"pass","evidence":"CLI exited 0. Independent parser read three fields and preserved the comma. Process exited.","artifacts":["<currentAttemptDir>/quoted.txt"]}
```

Use `fail` or `blocked` for an unmet criterion. Rerun stale evidence. Diagnose three identical failures or five cycles on a goal, checkpoint it as failed and report the gap. A retry uses `complete-goals` with `retryFailed:true` only after changing the approach. Pause immediately if the user stops the run.

## Checkpoint and finish

For a verified intermediate goal use `{"operation":"checkpoint","goalId":"G001","status":"complete","evidence":"<observations>"}`. Then call `complete-goals` again. Use `blocked` or `failed` with a specific diagnosis for unfinished work.

For a final goal or validation batch read the full workflow and call `{"operation":"checkpoint","printTemplate":true,"goalId":"G002"}`. Freeze changes. Recheck all criteria against the current tree. The lead runs hands-on QA. A separate deep gate-reviewer audits the result after evidence is recorded. Use a fresh `verify_loop_<label>` task name on named hosts and include the actual handle in `gateReview.reviewer`. Fill the returned template from real evidence under this attempt. Submit `checkpoint` with `qualityGateJson` as an **inline JSON string**. Record unresolved review blockers with `record-review-blockers`. Never substitute self-review for a required independent verdict.

Only after a successful gated checkpoint may the lead complete a matching host goal. Require `complete-goals` to return `done:true` and check the final summary. Report the outcome, evidence paths, cleanup and any remaining blockers.
