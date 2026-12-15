# Pause and resume a workflow

A user can pause a claimed task, resume it under the same thread and inspect the proof attached to completion.

## Sub-features

- `workflow-claim` reserves the ready task and exposes its attempt.
- `workflow-pause` prevents completion while paused.
- `workflow-resume` completes the original attempt and preserves its history.

## How to get to it (user POV)

Use the CLI's `workflow` command to start, pause or resume a graph. Use `task` to claim
and finish work, then `status` for the live run and its ledger.

## Driving it with verify.mjs

Preconditions:

- The baseline is clean. No run named `sample` exists.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs workflow` and check these steps.

- **Start and claim.** `omc workflow -` starts `sample` with `check` ready. `omc task -` returns the claim's ID and attempt.
- **Pause.** After the pause response, completing the same task exits 1 with `No active run`. The paused run file stays byte-identical.
- **Resume.** The same thread resumes. `omc status '{"key":"sample"}'` shows `check` running. The helper saves that output as `status.json`.
- **Finish and reopen.** Complete with `status.json` attached. The ledger view must match `run.json` in order, from `started` through `claimed`, `pause`, `resume` and `complete`. Confirm ownership, completed state and the artifact's SHA-256.

## Gotchas

- The failed completion is deliberate. A different failure or a write during the pause fails this journey.
- A claim reserves work without launching a worker. Use [Codex integration](host.md) for dispatch proof.
