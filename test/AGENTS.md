# Testing Oh My Codex

This scope covers disposable fixtures, real Codex sessions and recorded comparisons
(inventory score 9). Run the commands below from the repository root.

## Choose the boundary

| Change                         | First check                                                       | What it exercises                                                              |
| ------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Run or proof lifecycle         | `node --test test/workflow.test.mjs`                              | Claims, retries, concurrent writers, stale evidence and ownership              |
| Skill loading or bundled tools | `node --test test/local-tools.test.mjs test/skill-tools.test.mjs` | Manifest links, CLI, stdio and helper subprocesses                             |
| Package contents               | `node --test test/standalone.test.mjs`                            | Copied plugin with an empty executable search path and unrelated installations |
| Hook behavior and dispatch     | `node --test test/hooks.test.mjs test/dispatch.test.mjs`          | Event ordering, guards, role delivery and interruption                         |
| Memory                         | `node --test test/memory-*.test.mjs`                              | Scope, policy, recall, learning and integrity                                  |
| Recorded outcomes              | `npm run benchmark:replay`                                        | Temporary copies, original baselines and all four recorded patches             |

## Fixtures and assertions

- Add Node suites as top-level `*.test.mjs` files. Nested benchmark subjects include deliberately
  broken baselines. Use the package test glob to avoid running them as product suites.
- `fixture(t)` in [fixture.mjs](fixture.mjs) separates project, home and plugin data and registers
  teardown. Use `put` for inputs, `fire` for hook events and `call` for a tool's short name.
  A direct call bypasses the stdio transport. Exercise the binary for protocol changes.
- [memory-fixture.mjs](memory-fixture.mjs) adds `project(t)`, bound turns, edit events and receipts.
  Keep Git history and note text inside the disposable fixture.
- [codex-smoke.mjs](codex-smoke.mjs) installs the checkout into a fresh home and trusts only that
  copy's hook hashes. Preserve the loopback provider, restricted approvals and shutdown in `finally`.
  Extend [desktop-host.mjs](desktop-host.mjs) for delivery and [memory-host.mjs](memory-host.mjs)
  for cross-thread recall. Check both the tool result and the next model input or on-disk effect.
- Report AST and TypeScript discovery separately from operations requiring their optional binaries.
  Use the local transport cases in [mcp.test.mjs](mcp.test.mjs) for remote protocol changes.
- Keep host fixtures isolated. Check the installed digest, trust and fresh thread separately.
  A synthetic reply exercises transport and state. Record signed-in behavior separately.

## Preserve the comparison

Keep the order and provenance of [native-registry.json](fixtures/native-registry.json) intact.
Do not refresh hashes or change [recorded inputs](benchmark/README.md) to accommodate a failing test.
The benchmark graders live outside the copied subjects. Keep them independent of solution code.
Report historical replay separately from current comparisons. A missing matched reference leaves
relative quality inconclusive.
