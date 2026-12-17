# Use the plugin inside Codex

A user can invoke a workflow in a Codex thread, request a review, receive worker results and recover permitted project notes in a new thread.

## Sub-features

- `host-discovery` loads skills, hooks and MCP servers from the local marketplace.
- `host-workflow` resumes an unfinished task and protects planning turns.
- `host-delivery` checks worker routing, review receipts and settings reload.
- `host-recall` checks fresh-thread recall, scoped delivery, corrections and opt-outs.

## How to get to it (user POV)

Use the installed plugin in a new Codex thread. The harness submits prompts including
`run mass ulw on the fixture`, `ulw-plan a fixture`, `ulw-plan review fixture` and
`Investigate the login sequence`. It also calls the plugin's tools through Codex.

## Driving it with verify.mjs

Preconditions:

- The baseline passes, `codex --version` works, and the host permits a temporary local marketplace, subprocesses and a loopback listener.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs host` once for all the following paths.

- **Install and discover.** The repository's `test:codex` harness starts the app server with an isolated home, trusts only the disposable copy's hook hashes and checks its catalogs. Look for 30 skills, twelve hooks, four servers and 22 MCP tools in `host.log`. The host also writes one local observation into the disposable profile with `omo_feedback`.
- **Check the active copy.** Look for `Verified active runtime` with its exact digest. The test drives batch reads, a live DAG, a dependency change, cancellation, retirement and routing preview with stale replay denial. `Verified onboarding hold` checks opt-in request counts and the shutdown callback on archive.
- **Read text.** Look for `Verified fresh workspace reads`. The host checks a changed file, a rejected outside path, pagination and a read-only worker's result.
- **Run and plan.** The mass workflow must receive a Stop reminder and persist completion. The planning turn must reject an unrelated write. The review must use a fresh, neutral assignment. These assertions run before the final `PASS` line.
- **Recover.** Look for `Verified compaction manual` and `Verified compaction auto`. The harness requests compaction through the app server, then triggers it with high synthetic token usage. Each path must emit PreCompact, PostCompact and SessionStart in order. Only SessionStart supplies the checkpoint. The next model request must contain one checkpoint with the same task, attempt and worker name. The ledger must contain one claim.
- **Dispatch.** Inspect `Desktop dispatch and reload` for 24 unique delivery receipts with roles, models and efforts. The two Explore entries demonstrate the settings change.
- **Check an assigned worker.** Look for `Verified live list_agents, send_message, child ACK and downstream DEFER_SHIPPING`. A separate claimed worker must acknowledge the exact update and retrieve the missing caveat through its scoped result tool. Codex 0.178 can return an empty send response. The plugin waits for the child's matching ACK before reporting delivery.
- **Recall.** Look for both `Verified artifact reflection` and `Verified real edit`. The harness checks the next model inputs after a new thread, a source change, a correction and a memory opt-out.
- **Inspect an interrupted delivery.** Look for `Verified local handoff and feedback after simulated device loss`. A completed run records an unresolved desktop action, rejects replay and returns redacted local reports. No device action is issued.
- **Finish.** Require the Codex `PASS` summary, exit 0, and a cleaned proof. Record the AST and LSP coverage exactly as reported.

## Gotchas

- The app server, plugin and workers are real. The model replies come from a local Responses fixture. This covers protocol behavior without a signed-in inference request.
- The harness filters PATH directories containing OMO. On POSIX the helper exposes an available `tsc` alone in a temporary bin directory. Missing ast-grep or TypeScript 7 limits the corresponding checks to discovery.
- Codex can warn that it skipped PATH aliases for a temporary home. Keep stderr and check the full summary. Never point the fixture at a personal profile to remove that warning.
