---
name: ulw-execute
description: "Execute or resume a named OMO Markdown plan, with Boulder state, delegated work, verified checkboxes and an explicit partial-delivery report."
---

# Execute an approved plan

The lead selects, coordinates and verifies handoffs. Use permitted [Codex agent dispatch](../ultrawork/references/agents.md) for implementation and verification. Read [the run protocol](../ultrawork/references/runs.md) and [the verification rubric](references/verification.md) before the first assignment. When delegation is restricted, identify the unavailable independent checks and do the permitted work. Never count a local pass as independent verification.

## Select and register

1. Call `omo_status`, inspect `.oh-my-codex/boulder.json` if present and read the complete relevant plan. Prefer the explicit name or unique substring, then a matching owned active or paused run, then the only suitable plan. Ask a single selection question for genuine ambiguity.
2. With no plan and an explicit execution request with a concrete objective, use the [plan format](../ulw-plan/references/plan.md) to bootstrap one. In this execution session plan-consultant and plan-reviewer are locked. Check assumptions, design, scope, tests, QA and dependencies before execution. An unclear objective needs clarification. An ordinary planning approval alone never starts execution.
3. Inspect the worktree and applicable instructions. Keep each independently integrated phase isolated when authorized. `--worktree` identifies an existing task-owned checkout to validate and reuse. Keep the lead and its ledger in one workspace. Verify integration before marking progress. For `--make-pr` use [GitHub](../github/SKILL.md) for the authorized PR lifecycle, report the URL and honor merge permissions. `--ship` requests following it through CI, review, repairs and merge within the user's authority. Never infer permission to publish from a plan file.
4. Register the end state and exact stop condition in the available goal tool when supported. Mirror the plan in `update_plan`, tracking one current item. Start with `omo_workflow` using `{"action":"execute","key":"run-export","plan":"export"}`. For `--light` include `"profile":"light"` **on execute**. Otherwise use the standard profile. Resume with `{"action":"resume","key":"run-export"}`. Reconcile ownership and workers before any takeover. Resume keeps the original profile.

The plugin manages `.oh-my-codex/boulder.json` v2, the plan's top-level markers, `.oh-my-codex/runs/<key>.json` and `.oh-my-codex/ulw-execute/ledger.jsonl`. Pause before revising scope or changing a plan. Fill missing write scopes before execution. Empty write scopes mean read-only. Keep unrelated work intact.

## Recover a checkpoint

Before resuming, confirm the prior workers have stopped in the host. Compare the plan marker with the keyed `omo_status` ledger, current files and approval for this attempt. Only the owning lead may reconcile them. Never edit checkboxes by hand.

- If an interrupted write left only a stale marker or missing ledger mirror, use `omo_workflow` with `{"action":"sync","key":"<owned key>"}` and reread the plan and ledger. A paused run leaves plan markers untouched.
- If proof or approval is stale, hold dependents. Sync cannot validate work. Recheck the current revision, obtain fresh independent approval on standard runs and use `omo_task` action `complete` to update the marker. Reread the plan and ledger. If recovery is refused or the plan changed externally, preserve edits and seek an authorized new run.

## Standard checkpoints

Claim via `omo_task`. On named Codex hosts send the returned `spawn` object and verify delivery in `omo_status` detail `workers`. Assign independent scopes together. Honor the task category and name one concrete scenario, failure triggers, evidence paths and cleanup in each brief. Bind a returned agent id with `assign` and record tier and findings with `note`. An acknowledgement is insufficient. Verify against the plan, inspect actual test output and have a fresh verifier attempt to disprove the result.

Finish the work and record evidence before starting the verifier. For a single criterion supplied on completion, the capture must already exist unchanged at verifier launch. Read `omo_status` and use the exact `running[].reviewPrefix` for this checkpoint followed by a unique tail as the `omo_role` task name. Request a separate `qa-executor`, `code-reviewer` or `gate-reviewer` in a fresh context. Require inspection of the actual outputs and captures. Keep new verifier reports outside those paths. After edits, new evidence, pause, interruption or veto, wait for authorized resumption and obtain fresh approval. Use the same dispatch checks. Wait for the result, inspect its evidence and pass its exact returned handle as `reviewer`. Bound Codex calls check that this handle was observed and has not certified an earlier checkpoint in this run. A second verifier cannot reuse the implementer's handle. A standalone CLI can record an external review only as reported.

For each criterion use action `evidence` with the task id, attempt, one-based criterion, result, literal invocation, surface, observed evidence, nonempty artifact paths and cleanup read-back. Send `evidence` as one string describing the observation and `artifacts` as an array of workspace-relative file names. On a single-criterion task those fields can go straight on `complete`. For every standard `complete` include the observed summary and a separate reviewer receipt as below. Replace every example value. The verifier must probe triggered classes and explain each exemption.

```json
{
  "action":"complete","key":"run-export","id":"T1","attempt":1,
  "evidence":"Independent CSV parser read the expected three fields.",
  "surface":"cli","invocation":"node cli.js test/quoted.json","artifacts":[".oh-my-codex/evidence/export.csv"],
  "cleanup":"CLI process exited. Fixture removed and directory rechecked.",
  "commands":["node --test test/csv.test.js passed 6/6"],
  "reviewer":"<actual independent agent id>","verdict":"confirmed","review":"Verifier reran the original failing case and compared all parsed values.",
  "adversarial":{
    "malformed_input":"Truncated JSON failed with exit 2.",
    "prompt_injection":"No model or instruction input.",
    "cancel_resume":"One-shot synchronous command.",
    "stale_state":"Replaced the input and saw the new value.",
    "dirty_worktree":"Unrelated fixture change remained intact.",
    "hung_commands":"No external processes.",
    "flaky_tests":"Three clean fixture runs matched.",
    "misleading_success_output":"Checked exit and parsed contents.",
    "repeated_interruptions":"No resumable operation or partial output."
  }
}
```

Read back the changed checkbox and status after each successful checkpoint. A failed gate uses `fail` with the failing check and first error line, `failureClass` (`product` or `harness`) and a concrete observation. Change approach before `retry`. The same signature twice, three product failures, a second harness failure or the four-hour checkpoint limit blocks the row. That limit counts from the row's first claim, across retries and ownership transfers, and an expired row is never dispatched again. Stop its workers. Use `block` for unavailable inputs. Blocked rows and their dependents become `[~]`. Deliver remaining independent units. Final verification checks landed work and reports outstanding gaps.

## Light profile

Keep the plan, single task-owned workspace, goals, tasks and delivery mode. Workers run their own tests. Close each implementation row with the observed results for all criteria. No per-step artifacts or separate review are required. The tool combines final checks into `final-verification`. A new light run starts it pending unless the plan's own final wave is already checked, so checked implementation rows alone never skip it. Run the entire plan's commands and one real integration scenario there. Capture one artifact with invocation and cleanup. Repair failed final checks within the retry limits. Never silently downgrade a standard run.

## Completion

At each handoff or restart, read `omo_status` with the owned key. Summarize `progress.active`, waiting and blocked reasons, and `progress.next` or its hold. Check counts and page the ledger when truncated. Read `delivery` separately, even on a completed run. Follow [delivery checkpoints](references/delivery.md) before any external action. A completed plan can still have an unresolved send, pending CI or a queued merge.

Reconcile the plan, ledger, cleanup and requested delivery. A final `ORCHESTRATION COMPLETE` report names the plan, verification commands, artifacts, and outstanding gaps by id. Any failed or blocked row means partial delivery. Mark the goal complete only after every requested outcome is verified.
