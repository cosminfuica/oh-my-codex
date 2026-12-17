# Oh My Codex

Generated 2026-12-15 13:12 UTC from `main` at `9f5560a`.

## Overview

This repository ships a standalone Node.js ESM plugin for Codex. Codex owns the model,
worker processes and permissions. The plugin supplies hook context, MCP tools, workflow
state and packaged skills. It runs from source on Node 22.14+ with no build step.

## Structure

| Path                                                                             | Responsibility                                                                   |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [.agents/plugins/marketplace.json](.agents/plugins/marketplace.json)             | Local marketplace entry pointing at the installable directory                    |
| [plugins/oh-my-codex/](plugins/oh-my-codex/)                                     | Entire distribution, including manifests, runtime, prompts, skills and notices   |
| [scripts/](scripts/)                                                             | Installed file and catalog comparison, optional live MCP probe                   |
| [test/](test/)                                                                   | Node suites, disposable Codex host, captured registrations and benchmark replays |
| [.agents/skills/verify-oh-my-codex/](.agents/skills/verify-oh-my-codex/SKILL.md) | Checkout-only verification and feature recipes                                   |

Read [plugins/AGENTS.md](plugins/AGENTS.md) before changing the distribution and
[test/AGENTS.md](test/AGENTS.md) when working with fixtures or host tests.

## Where to look

| Task                          | Start here                                                                                         | Check alongside it                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Installation or version       | [plugin.json](plugins/oh-my-codex/plugin.json), [package.json](package.json)                       | [Installed comparison](scripts/verify-installed.mjs) compares the full file set and bytes            |
| Hook triggers and permissions | [Hook declarations](plugins/oh-my-codex/hooks/hooks.json)                                          | [Hook tests](test/hooks.test.mjs) and [host test](test/codex-smoke.mjs)                              |
| Tool names and schemas        | [mcp.json](plugins/oh-my-codex/mcp.json), [tool catalog](plugins/oh-my-codex/lib/tool-catalog.mjs) | [Coverage table](docs/coverage.md) and [registration audit](test/coverage.test.mjs)                  |
| Role selection and delivery   | [Dispatch guide](docs/dispatch.md)                                                                 | [Routing tests](test/routing.test.mjs) and [desktop probes](test/desktop-host.mjs)                   |
| Plans, tasks and recovery     | [Run protocol](plugins/oh-my-codex/skills/ultrawork/references/runs.md)                            | [Operations guide](docs/operations.md) and [workflow tests](test/workflow.test.mjs)                  |
| Note privacy and recall       | [Memory guide](docs/memory.md)                                                                     | [Memory fixture](test/memory-fixture.mjs) and [host checks](test/memory-host.mjs)                    |
| Upstream parity               | [Native port](docs/native.md)                                                                      | [Notices](plugins/oh-my-codex/NOTICE.md) and [captured registry](test/fixtures/native-registry.json) |

## Code map

Paths below are relative to `plugins/oh-my-codex/lib/`. Counts are direct static
importers in tracked JavaScript and TypeScript at the revision above. The stdio
server also loads its selected tool set dynamically.

| Symbol           | Module        | Importers | Role                                                        |
| ---------------- | ------------- | --------: | ----------------------------------------------------------- |
| `hook`           | `hooks.mjs`   |         2 | Routes Codex events under a per-thread lock                 |
| `invoke`         | `tools.mjs`   |         2 | Validates and dispatches CLI and local MCP requests         |
| `sessionContext` | `storage.mjs` |        10 | Recovers the bound workspace and worker permissions         |
| `config`         | `config.mjs`  |         8 | Merges profile and project layers                           |
| `ready`          | `graph.mjs`   |         4 | Selects runnable nodes with disjoint write scopes           |
| `workerProfile`  | `roles.mjs`   |         3 | Resolves the model and effort before rendering instructions |

## Commands

Run from the checkout root. The CLI uses the current directory as its workspace.
Use Git for the tests and project memory. Match [CI](.github/workflows/static-checks.yml)
with Node 24 and the locked npm dependencies. On Node 22 the development tools need
22.18 or newer. CI runs three static checks after a clean dependency install. Separate jobs run
offline contracts, historical replay and CLI journeys, and a pinned Codex host with loopback replies.

```sh
npm run omc -- doctor
npm run omc -- help workflow
npm run format:check
npm run lint
npm run knip
npm test
npm run test:codex
```

- `npm test` runs the top-level Node suites. `npm run audit:native` runs just the registration audit.
- For recorded behavior checks, invoke `$verify-oh-my-codex` in Codex or run
  `./.agents/skills/verify-oh-my-codex/verify.mjs workflow` for a disposable pause and resume test.
- `npm run test:codex` needs Codex on PATH and local loopback access. It uses synthetic model replies.
  The `check` script chains the Node suite and this host test. There is no separate type-check script.
- For a configured installation, `npm run verify:installed -- --runtime --strict` checks matching files,
  hook trust and enabled tool catalogs. It leaves trust unchanged. Follow [upgrade and rollback](docs/operations.md#upgrade-and-rollback) and verify a fresh thread.

## Conventions and pitfalls

- Keep repository-only helpers outside the installable directory. An installed plugin cannot rely on
  the checkout, npm packages or a separate OMO installation.
- Follow [Biome](biome.json) for two-space indentation, double quotes and optional semicolons.
  The `format` script writes across its configured files. Use the read-only check for review.
- [Oxlint](oxlint.config.ts) and [Knip](knip.json) treat imported modules differently. Register new
  subprocess or manifest entry points that Knip cannot follow. Preserve the recorded benchmark inputs.
- Edit bundled prompts and policy directly. Follow [local validation](docs/native.md#reproduce-the-bundled-inputs)
  and review the exact prompt diff. Keep the original fingerprints, registrations and licenses intact.
- Keep personal settings, plugin data and workflow evidence out of commits. The live MCP probe sends
  public examples to external services and is separate from the local suites.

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
