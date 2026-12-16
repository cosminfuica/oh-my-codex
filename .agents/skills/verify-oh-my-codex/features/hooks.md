# Drive a thread through the hook and MCP entry points

A user's Codex thread receives OMO context at session start and on each prompt, a reminder at Stop while work bound in that turn is unfinished, feedback after an edit and a write guard while planning. A malformed event never blocks the turn.

## Sub-features

- `hooks-context` injects the model preset at SessionStart and the requested skill pointer on UserPromptSubmit.
- `hooks-continuation` blocks one Stop per turn while a run bound in that turn has ready work.
- `hooks-edit` names the edited files after `apply_patch` and points at diagnostics.
- `hooks-guard` denies a source edit during an `ulw-plan` turn.
- `hooks-fail-open` answers malformed input with a system message and exit 0.

## How to get to it (user POV)

Start a thread, submit `ulw ...` or `ulw-plan ...`, let the model edit a file and finish the turn. Codex runs `plugins/oh-my-codex/bin/hook.mjs` once per event with the event as JSON on stdin. It starts `bin/server.mjs` for the plugin's tools and passes the thread ID in `_meta.threadId`.

## Driving it with verify.mjs

Preconditions:

- The baseline is clean. Thread `verify` has no binding in plugin data. The helper writes `token.js` into the project.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs hooks` and check these steps.

- **Start.** `SessionStart` with source `startup` returns `additionalContext` containing `<omo-native-preset name="gpt-5.5">`.
- **Arm.** `UserPromptSubmit` for turn `t1` with `ulw finish the sample run` points at `skills/ultrawork/SKILL.md`.
- **Bind work.** A `tools/call` of `omo_workflow` through `bin/server.mjs` starts `sample` with `check` ready. A fresh `omc status '{"key":"sample"}'` reports `active`.
- **Continue.** `Stop` for turn `t1` returns `decision: block` with `unfinished work in sample`. The same Stop with `stop_hook_active: true` returns `{}`.
- **Edit feedback.** `PostToolUse` for an `apply_patch` of `token.js` returns post-edit context naming `["token.js"]`.
- **Plan guard.** `UserPromptSubmit` for turn `t2` with `ulw-plan the token migration` points at `skills/ulw-plan/SKILL.md`. A `PreToolUse` `apply_patch` of `token.js` returns `permissionDecision: deny` because planning is read-only.
- **Fail open.** The raw input `{not json` exits 0 with a `systemMessage` starting `Oh My Codex skipped this hook:`. `thread.json` holds the thread state after these events.

## Gotchas

- The server serves only a thread that a hook has bound. A `tools/call` before the first hook event fails with `Thread has no OMO workspace binding`.
- Only an `omo_workflow` or `omo_task` call after a `UserPromptSubmit` binds its run to the turn. A new user prompt clears that binding, so the next Stop stays silent until such a call repeats in the new turn. After one reminder, further Stops in the same turn return `{}`.
- Claim receipts and memory reflection are off with clean settings, so an unverified "All tests pass" passes Stop. To test them, write `{"oh_my_codex":{"claim_receipt_nudge":true}}` to `oh-my-codex/settings.jsonc` under `env.CODEX_HOME` in a repro module.
- Codex itself is absent. Hook trust, event ordering and worker delivery receipts need the [host journey](host.md).
