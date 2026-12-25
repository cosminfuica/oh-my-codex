# Oh My Codex

Generated 2026-12-19 UTC from `main` at `5ae470b`.

## Overview

Standalone Node.js 22.14+ ESM plugin for Codex (`v0.7.2`, Agent Plugins 1.0.0, zero npm runtime
deps, no build step). Codex owns the model, worker processes and permissions; the plugin supplies
12 lifecycle hooks, 4 local stdio MCP servers (16 `oh_my_codex` tools plus `_ast_grep`, `context7`
and `grep_app`), workflow/loop/research/memory state and 30 packaged skills.

## Structure

| Path                                                                             | Responsibility                                                                          |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [.agents/plugins/marketplace.json](.agents/plugins/marketplace.json)             | Local marketplace entry pointing at `./plugins/oh-my-codex`                             |
| [plugins/oh-my-codex/](plugins/oh-my-codex/)                                     | Entire installable distribution: manifests, `bin/`, `lib/`, prompts, 30 skills, notices |
| [scripts/](scripts/)                                                             | Installed comparison, feedback triage, reproducible `.tar.gz` packaging, live MCP probe |
| [test/](test/)                                                                   | 46 top-level Node suites, shared fixtures, Codex host harnesses and benchmark replays   |
| [docs/](docs/)                                                                   | Runtime, dispatch, operations, feedback, memory, native port and agent workflow docs    |
| [.agents/skills/verify-oh-my-codex/](.agents/skills/verify-oh-my-codex/SKILL.md) | Checkout-only disposable verification harness (`verify.mjs`) and 8 feature recipes      |
| [.agents/skills/verify-write-lock/](.agents/skills/verify-write-lock/SKILL.md)   | Exhaustive check that `locked()` in `lib/storage.mjs` admits one writer (`check.mjs`)   |

Read [plugins/AGENTS.md](plugins/AGENTS.md) before changing the distribution (zero `AGENTS.md`
files live inside `plugins/oh-my-codex/`) and [test/AGENTS.md](test/AGENTS.md) when working with
fixtures, parity baselines or host tests.

## Where to look

| Task                          | Start here                                                                                         | Check alongside it                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Installation and packaging    | [plugin.json](plugins/oh-my-codex/plugin.json), [package.json](package.json)                       | [Installed comparison](scripts/verify-installed.mjs), [tarball packager](scripts/package.mjs)                                                  |
| Hook triggers and permissions | [Hook declarations](plugins/oh-my-codex/hooks/hooks.json)                                          | [Hook tests](test/hooks.test.mjs), [host smoke](test/codex-smoke.mjs)                                                                          |
| Tool names and feature gates  | [mcp.json](plugins/oh-my-codex/mcp.json), [tool catalog](plugins/oh-my-codex/lib/tool-catalog.mjs) | [Coverage](docs/coverage.md), [feature controls](docs/feature-controls.md), [audit](test/coverage.test.mjs)                                    |
| Role selection and delivery   | [Dispatch guide](docs/dispatch.md)                                                                 | [Routing](test/routing.test.mjs), [desktop](test/desktop-host.mjs), [outcomes](test/outcomes-host.mjs)                                         |
| Plans, loops and recovery     | [Run protocol](plugins/oh-my-codex/skills/ultrawork/references/runs.md)                            | [Operations](docs/operations.md), [workflow tests](test/workflow.test.mjs)                                                                     |
| Feedback signals and triage   | [Feedback guide](docs/feedback.md), [triage CLI](scripts/feedback.mjs)                             | [Inbox](plugins/oh-my-codex/lib/feedback.mjs), [signals](plugins/oh-my-codex/lib/feedback-signals.mjs)                                         |
| Note privacy and recall       | [Memory guide](docs/memory.md)                                                                     | [Memory fixture](test/memory-fixture.mjs), [host checks](test/memory-host.mjs)                                                                 |
| Upstream parity and checksums | [Native port](docs/native.md)                                                                      | [Notices](plugins/oh-my-codex/NOTICE.md), [hashes](plugins/oh-my-codex/licenses/skills.sha256), [registry](test/fixtures/native-registry.json) |

## Code map

Paths are relative to `plugins/oh-my-codex/lib/`. Counts are direct static named-symbol importers
across 540 tracked JS/TS files at `5ae470b`. `bin/hook.mjs` and `bin/server.mjs` load runtime
modules dynamically after `enableCompileCache()`.

| Symbol           | Module              | Importers | Role                                                               |
| ---------------- | ------------------- | --------: | ------------------------------------------------------------------ |
| `hook`           | `hooks.mjs`         |         1 | Routes 12 Codex lifecycle events under per-thread lock             |
| `invoke`         | `tools.mjs`         |         2 | Validates and dispatches CLI and local MCP calls                   |
| `sessionContext` | `storage.mjs`       |        28 | Recovers bound workspace, thread state and worker permissions      |
| `config`         | `config.mjs`        |        20 | Merges layered JSONC profile and project settings                  |
| `getRun`         | `run-store.mjs`     |        13 | Loads and validates versioned `.oh-my-codex/runs/<key>.json` state |
| `canRun`         | `mcp/workspace.mjs` |         8 | Gates workspace-scoped MCP/memory operations and checked edits     |
| `ready`          | `graph.mjs`         |         5 | Selects runnable DAG nodes with disjoint write scopes              |
| `workerProfile`  | `roles.mjs`         |         4 | Resolves model and effort before rendering worker instructions     |

Other high-centrality hubs: `worker-lifecycle.mjs#hostFailure` (9), `native/ulw-loop/types.mjs#UlwLoopError`
(17); module-level: `execution.mjs` (14), `receipts.mjs` (14), `memory/note.mjs` (13).

## Commands

Run from the checkout root; the CLI uses the current directory as its workspace. Git is required
for tests and project memory. Match [CI](.github/workflows/static-checks.yml) with Node 24 and
locked npm dependencies (dev tools on Node 22 require 22.18+). CI runs `check` (`format:check`,
`lint`, `knip`), network-isolated `offline` (`npm test`, `audit:native`, `benchmark:replay`,
`verify.mjs cli`) and macOS `host` (pinned Codex `0.178.0` on loopback).

```sh
npm run omc -- doctor
npm run omc -- help workflow
npm run format:check
npm run lint
npm run knip
npm test
npm run test:codex
```

- `npm test` runs 46 top-level Node suites; `npm run audit:native` runs the registration audit;
  `npm run benchmark:replay` replays parity benchmarks; `npm run check` chains `test` and
  `test:codex` (no separate type-check script).
- Disposable checks: invoke `$verify-oh-my-codex` in Codex or run
  `node .agents/skills/verify-oh-my-codex/verify.mjs <target>` (`workflow`, `plan`, `loop`,
  `research`, `memory`, `hooks`, `host`, `upgrade --rev <sha>`, `cli`, `all`, `gate`). After a change
  to the lock in `lib/storage.mjs`, run `./.agents/skills/verify-write-lock/check.mjs` (~15 s).
- Installed and release checks: `npm run verify:installed -- --runtime --strict` checks files,
  skills, hook trust and live MCP catalogs without modifying trust (follow
  [upgrade and rollback](docs/operations.md#upgrade-and-rollback) and verify a fresh thread);
  `node scripts/package.mjs` emits a reproducible `.tar.gz` under `.oh-my-codex/dist/`.
- `npm run test:mcp:live` sends fixed public examples to external services (separate from local
  suites).

## Conventions and pitfalls

- Keep repo-only helpers and `AGENTS.md` files outside `plugins/oh-my-codex/`. Installed copies
  cannot rely on the checkout, npm packages or another OMO install; never write binaries, `.pyc`
  (`python3 -B`) or `--persist` output inside skill directories.
- [Biome](biome.json) formats an explicit allowlist (2-space, `lf`, width 110, double quotes,
  optional semicolons; omits `docs/agents/*.md`, `SKILL.md`, `.oh-my-codex/`). Use `format:check`
  for review.
- [Oxlint](oxlint.config.ts) and [Knip](knip.json) ignore `lib/native/**` (lint / exports),
  `test/benchmark/{cache,intervals}/**` and 6 bundled skills (`debugging`, `frontend`,
  `programming`, `ulw-plan`, `ulw-research`, `visual-qa`). Register new subprocess or manifest
  entry points in `knip.json`.
- Edit bundled prompts and policy directly, following
  [local validation](docs/native.md#reproduce-the-bundled-inputs) and reviewing the prompt diff.
  Preserve `prompts/source-fingerprints.json`, `licenses/skills.sha256`, `NOTICE.md` and frozen
  captures (`test/fixtures/native-registry.json`, `test/fixtures/parity/prompt-inputs.json`,
  `test/benchmark/{cache,intervals,results}/`, `test/benchmark/parity/pilot.sha256`).
- Keep personal settings, `PLUGIN_DATA` (memory/feedback), `.oh-my-codex/evidence/` and
  `.oh-my-codex/dist/` out of commits. Never run `verify.mjs` mutations in the checkout, replay
  pending `feedback publish` / PR-ship calls (reconcile instead), hand-edit generated tables in
  `ulw-research/references/` or `import` `visual-qa.mjs` (subprocess only).

## Agent skills

### Issue tracker

Track issues and specs in GitHub Issues for `cosminfuica/oh-my-codex`. See [issue tracker](docs/agents/issue-tracker.md).

### Everyday plugin feedback

On the first implementation task in this checkout each day, the lead checks
`npm run --silent feedback -- due`. Skip during planning, read-only work, opt-out or a triage
assignment. If cases are due and delegation is allowed, send the returned assignment to one
fresh, independent Explore agent with no inherited conversation. Keep the requested work moving.
Check the worker's evidence, alert the user to critical findings and record each verdict with
`npm run --silent feedback -- review <id> <revision> <verdict>`. A failed investigation stays
unconfirmed. Prepare eligible local drafts and follow [feedback triage](docs/feedback.md)
for known issues and publication. Only publish with explicit user authorization. Require a
regression test for each confirmed defect when fixing it.

### Triage labels

Use the five default [triage labels](docs/agents/triage-labels.md).

### Domain docs

Oh My Codex uses a single context with one root glossary and shared decision records. See [domain docs](docs/agents/domain.md).
