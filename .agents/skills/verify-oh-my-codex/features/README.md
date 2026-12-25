# Oh My Codex verification map

Use this index to select the user paths affected by a change. Each row links to one
recipe. Follow every listed entry point for the feature and retain its evidence.

| Journey                          | What it proves                                                                                                | Files beside `proof.json` and `transcript.json` |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [Workflow recovery](workflow.md) | A paused claim rejects completion, resumes and records verifiable evidence                                    | `status.json`, `run.json`                       |
| [Plan drafting](plan.md)         | Draft visibility, edit preservation and inspection of a specific revision                                     | `draft.md`, `before-edit.md`, `plan.md`         |
| [Goal recovery](loop.md)         | A missing loop can start and an unproved goal survives a rejected checkpoint                                  | `goals.json`                                    |
| [Research audit](research.md)    | Source groups and counter-search determine readiness                                                          | `intake.txt`, `recount.txt`, `book.json`        |
| [Project notes](memory.md)       | A later thread finds a saved note, a changed source flags it and a forgotten note is gone                     | `note.json`                                     |
| [Hook session](hooks.md)         | Prompt context, the Stop reminder for bound work, edit feedback, the planning write guard and fail-open input | `thread.json`                                   |
| [Codex integration](host.md)     | Hook activation, MCP tools, guarded writes, worker delivery and memory across threads                         | `host.log`                                      |
| [Release rehearsal](upgrade.md)  | A trusted older CLI and the checkout can read paused work and recover after malformed state                   | `paused.json`, `draft.txt`                      |

## Baseline

Follow [Launch and Doctor](../SKILL.md#launch) first. Use the executable commands in the
recipes from the checkout root. The helper starts with an empty disposable workspace,
an isolated `CODEX_HOME` and `PLUGIN_DATA`, and the CLI thread `verify`. Initial `status`
must list no runs, plans or saved graphs. Each journey creates its own inputs.

## Reading the recipes

`omc` below denotes the checkout's `plugins/oh-my-codex/bin/omc.mjs` run by Node in
the disposable project. A trailing `-` takes JSON on stdin. A hook event goes to
`bin/hook.mjs` and a tool call to `bin/server.mjs` the way Codex sends them. The steps in
`proof.json` contain the literal payloads. Run the helper once per journey and inspect
its steps in order. Do not replay these mutations from the real project directory.
To cover a path no recipe drives yet, write a repro module as described in
[Reproduce a problem](../SKILL.md#reproduce-a-problem).

## Reporting

Report the journey, entry points exercised, observed state, evidence path and cleanup.
For a failure, quote the `FAIL` block and the saved `state` path. If a prerequisite
is missing, name it and keep the journey unverified. Put reproducible setup pitfalls
in that feature's Gotchas. Keep the recipe and helper in sync when a user path changes.
