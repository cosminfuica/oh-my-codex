# Oh My Codex verification map

Use this index to select the user paths affected by a change. Each row links to one
recipe. Follow every listed entry point for the feature and retain its evidence.

| Journey                          | What it proves                                                                        | Files beside `proof.json`                |
| -------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------- |
| [Workflow recovery](workflow.md) | A paused claim rejects completion, resumes and records verifiable evidence            | `status.json`, `run.json`                |
| [Plan drafting](plan.md)         | Draft visibility, edit preservation and inspection of a specific revision             | `draft.md`, `before-edit.md`, `plan.md`  |
| [Goal recovery](loop.md)         | A missing loop can start and an unproved goal survives a rejected checkpoint          | `goals.json`                             |
| [Research audit](research.md)    | Source groups and counter-search determine readiness                                  | `intake.txt`, `recount.txt`, `book.json` |
| [Codex integration](host.md)     | Hook activation, MCP tools, guarded writes, worker delivery and memory across threads | `host.log`                               |

## Baseline

Follow [Launch and Doctor](../SKILL.md#launch) first. Use the executable commands in the
recipes from the checkout root. The helper starts with an empty disposable workspace,
an isolated `CODEX_HOME` and `PLUGIN_DATA`, and the CLI thread `verify`. Initial `status`
must list no runs, plans or saved graphs. Each journey creates its own inputs.

## Reading the recipes

`omc` below denotes the checkout's `plugins/oh-my-codex/bin/omc.mjs` run by Node in
the disposable project. A trailing `-` takes JSON on stdin. The transcript contains
the literal payloads. Run the helper once per journey and inspect its steps in order.
Do not replay these mutations from the real project directory.

## Reporting

Report the journey, entry points exercised, observed state, evidence path and cleanup.
For a failure, quote the attempted command and unmet expectation. If a prerequisite
is missing, name it and keep the journey unverified. Put reproducible setup pitfalls
in that feature's Gotchas. Keep the recipe and helper in sync when a user path changes.
