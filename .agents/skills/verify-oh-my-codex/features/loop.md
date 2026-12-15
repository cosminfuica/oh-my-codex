# Resume a goal after a rejected checkpoint

A user can return to an unfinished goal in the same thread. A premature completion request must leave the goal open.

## Sub-features

- `loop-start` distinguishes an empty thread from an existing brief.
- `loop-acquire` starts the next goal.
- `loop-recover` rejects missing evidence and resumes the same goal.

## How to get to it (user POV)

Use the CLI's `omc loop -` with the operations `status`, `create-goals`, `complete-goals`
and `checkpoint`. Keep the same thread between invocations.

## Driving it with verify.mjs

Preconditions:

- The baseline is clean. Thread `verify` has no prior loop.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs loop` and check these steps.

- **Inspect.** The first `{"operation":"status"}` reports `ULW_LOOP_PLAN_MISSING`.
- **Start.** `create-goals` with the brief `- Verify local CLI output` returns a goal ID. `complete-goals` acquires that ID.
- **Challenge completion.** A `checkpoint` with status `complete` and no criterion proof must return `ok: false` with `ulw_loop_criteria_not_all_pass`.
- **Recover.** A fresh `complete-goals` reports `resumed: true` and the same ID. The final `status` shows one goal in progress with three pending criteria. Find that ID and `in_progress` in `goals.json`.

## Gotchas

- A rejected loop operation can still exit 0. Check `ok` and the exact error code.
- This journey proves refusal and recovery. Final acceptance requires the separate QA and review steps in the loop workflow.
