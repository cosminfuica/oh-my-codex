# Testing Oh My Codex

Disposable fixtures, live Codex app-server sessions, and immutable parity benchmarks (score 14; distinct domain: 46 suites, 4 shared fixtures, 4 host harnesses, 8 subdirs). Run commands from the repository root.

## STRUCTURE

- `*.test.mjs`: 46 top-level `node:test` suites (`npm test` glob).
- `fixture.mjs` + `*-fixture.mjs`: isolated workspace/home/data builders (`t.after` teardown).
- `codex-smoke.mjs` + `*-host.mjs`: live Codex app-server E2E harness (`npm run test:codex`).
- `fixtures/`: immutable upstream capture ([native-registry.json](fixtures/native-registry.json)), `parity/` hashes/tests, and `skills/` exercises.
- `benchmark/`: byte-frozen broken baselines (`cache/`, `intervals/`), `results/*.patch`, independent `grade*.mjs`, and preregistered `parity/` pilot ([benchmark/README.md](benchmark/README.md)).

## WHERE TO LOOK

| Change                     | First check                                                                                                                                                                  | What it exercises                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Workflow, pool, completion | `node --test test/workflow.test.mjs test/workflow-authorization.test.mjs test/ulw-completion.test.mjs`                                                                       | Claims, locks, retries, concurrent writers, stale evidence, verdicts                    |
| Workers, routing, team     | `node --test test/routing.test.mjs test/dispatch.test.mjs test/worker-lifecycle.test.mjs test/worker-authorization.test.mjs test/worker-results.test.mjs test/team.test.mjs` | Model/effort routing, desktop opaque spawns, attempt lifecycle, takeover                |
| Plans & review             | `node --test test/plans.test.mjs test/plan-dispatch.test.mjs test/review.test.mjs`                                                                                           | Plan visibility, checkpoints, review rounds, reviewer gating                            |
| Hooks, intent, edits       | `node --test test/hooks.test.mjs test/intent.test.mjs test/post-edit.test.mjs test/turns.test.mjs`                                                                           | Event ordering, guards, formatting hooks, turn concurrency                              |
| MCP, LSP, read, skills     | `node --test test/mcp.test.mjs test/lsp.test.mjs test/read.test.mjs test/local-tools.test.mjs test/skill-tools.test.mjs`                                                     | Stdio catalogs, AST/TS coords, batch ranges, skill subprocesses                         |
| Memory                     | `node --test test/memory-*.test.mjs`                                                                                                                                         | Scope, policy, recall, learning, transfer, onboarding, integrity                        |
| Upstream parity & audit    | `node --test test/coverage.test.mjs test/native.test.mjs test/native-skills.test.mjs test/parity.test.mjs`                                                                   | Immutable registrations, prompt digests, loop/skill-budget gates, pilot CLI             |
| Packaging & feedback       | `node --test test/standalone.test.mjs test/distribution.test.mjs test/feedback*.test.mjs test/controls.test.mjs`                                                             | Empty-PATH copy, reproducible tarball, inbox/triage/GitHub delivery                     |
| Live host & replay         | `npm run test:codex` and `npm run benchmark:replay`                                                                                                                          | Disposable app-server ([codex-smoke.mjs](codex-smoke.mjs)) and offline recorded patches |

## CONVENTIONS

- Add product suites only as top-level `*.test.mjs` files; nested `benchmark/{cache,intervals}/*.test.mjs` are deliberately broken baselines excluded from `npm test`, Oxlint, and Knip.
- Reuse shared fixtures instead of ad-hoc temp dirs (they use space-containing paths like `"project dir"` to catch quoting bugs):
  - [fixture.mjs](fixture.mjs): `fixture(t)` (`put`, `fire`, `call`, `workflow`, `task`, `status`), `plugin`, `cli`. Direct `call` bypasses stdio transport; spawn `bin/server.mjs` or `bin/omc.mjs` for protocol changes.
  - [worker-fixture.mjs](worker-fixture.mjs): `desktop(t)` (synthetic rollout JSONL + desktop spawn hooks) and `setup(t, settings)` (`models_cache.json` + routing).
  - [plan-fixture.mjs](plan-fixture.mjs): `prepare(t)` (plan visibility, review init/launch, `plan-reviewer` dispatch).
  - [memory-fixture.mjs](memory-fixture.mjs): `project(t)` (bound turns, patch edits, `node --test` receipts, Stop checkpoints).
- Extend live host coverage in [desktop-host.mjs](desktop-host.mjs) (worker delivery), [memory-host.mjs](memory-host.mjs) (cross-thread recall), or [outcomes-host.mjs](outcomes-host.mjs) (runtime digest, feedback, batch read, pool/team, routing controls, onboarding, archive `SessionEnd`) rather than growing [codex-smoke.mjs](codex-smoke.mjs). Assert both tool results and next-model input or on-disk effects.
- Report AST (`ast-grep`) and TypeScript (`tsc`) discovery separately from exec checks that skip when optional binaries are absent. Use local transport cases in [mcp.test.mjs](mcp.test.mjs) for remote protocol changes.
- `fixtures/parity/{loop-policy,skill-budget}.mjs` register `node:test` cases via side-effect import from `test/native.test.mjs`. `oxlint.config.ts` disables `unicorn/consistent-function-scoping` in `test/*.test.mjs` so fixture builders stay local.

## ANTI-PATTERNS

- Never point [codex-smoke.mjs](codex-smoke.mjs) at a real `HOME`/`CODEX_HOME`; preserve loopback replies, stripped `omo`/`senpi` PATH, hook-hash trust for only the temp install, no `.omo`/`auth.json` leaks, and `finally` shutdown + temp removal.
- Never alter or rehash immutable captures to fix a failing test: [native-registry.json](fixtures/native-registry.json) (order/provenance), [prompt-inputs.json](fixtures/parity/prompt-inputs.json), [pilot.sha256](benchmark/parity/pilot.sha256), or `benchmark/{cache,intervals,results}/`.
- Never copy `benchmark/grade*.mjs`, recorded patches, or parity harness files into a solver workspace; keep graders independent of solution code.
- Never report `benchmark:replay` patches or `parity/` pilot outputs as relative parity proof (`evaluate()` hardcodes `relative: "inconclusive"`). Keep synthetic loopback replies distinct from signed-in behavior.
- Never treat literal `test.skip`/`test.todo` strings in `receipt-controls.test.mjs` as real skips; they are child fixture scripts testing receipt rejection.
- Never leave leaked fixture child processes on abort/error (`lsp.test.mjs` asserts `ESRCH` cleanup).
