---
name: verify-oh-my-codex
description: "Verify, reproduce and regression-check Oh My Codex through the checkout CLI, the real hook and MCP entry points and a disposable Codex app-server session. Use after changing workflows, plans, goal loops, research, hooks, MCP, memory or worker dispatch; to turn a reported bug into a red/green repro; to prove a refactor left behavior byte-identical against an earlier commit; as the pre-push gate; or whenever reproducible behavior evidence is needed, even when the request only says 'test it', 'does it still work' or 'can you reproduce this'."
---

# Verify Oh My Codex

Start at the repository root. Every command below drives the real entry points in a disposable
sandbox and keeps its proof under `.oh-my-codex/evidence/`. Pick the check from the table, run it,
and read the [feature map](features/README.md) for what each journey proves.

## Pick what to run

Run journeys as `./.agents/skills/verify-oh-my-codex/verify.mjs <journey>...`. Source paths are
relative to `plugins/oh-my-codex/`. Suite `x` means `test/x.test.mjs`. Run suites together with
`node --test test/hooks.test.mjs test/intent.test.mjs`. When a journey fails, start in its row's sources.

| You changed | Journeys (wall time) | Focused suites |
| --- | --- | --- |
| `lib/{workflow,graph,tasks,evidence,run-store,worker-claim}.mjs` | `workflow` (~1 s) | `workflow`, `ulw-completion`, `worker-lifecycle` |
| `lib/{plans,execution,plan-dispatch,plan-observation,review}.mjs`, `skills/ulw-plan/` | `plan hooks` | `plans`, `plan-dispatch`, `review` |
| `lib/loop.mjs`, `lib/native/ulw-loop/` | `loop` | `native` |
| `lib/research.mjs` | `research` | `local-tools` |
| `bin/hook.mjs`, `hooks/hooks.json`, `lib/{hooks,stop,guards,session-guidance,keywords,receipts,post-edit,rules,comments,prompts}.mjs` | `hooks` (~1 s) | `hooks`, `intent`, `post-edit` |
| `bin/server.mjs`, `lib/{tools,tool-catalog,tool-schema}.mjs`, `lib/mcp/` | `hooks host` | `mcp`, `local-tools`, `coverage`, `lsp`, `read` |
| `lib/{roles,routing,agent-spawn,desktop,handoffs,dispatch-name,worker-identity}.mjs` | `host` (30-70 s) | `routing`, `dispatch`, `plan-dispatch` |
| `lib/memory.mjs`, `lib/memory/` | `memory host` | every `memory-*` suite |
| Version or stored run compatibility | [`--rev <trusted-commit> upgrade`](features/upgrade.md), then `host` | `standalone`, `workflow` |
| `locked`, `lockBusy` or lock recovery in `lib/storage.mjs` | [verify-write-lock](../verify-write-lock/SKILL.md) (~15 s), then `cli` | `hooks`, `workflow-authorization` |
| `lib/{config,storage}.mjs`, manifests, bundled skills, or unsure | `cli` (~2 s), then `gate` | the full `npm test` |

Run `gate` once before handing off (~1.5 min). It covers CI's static checks, the Node suite and
`all`. Rehearse a release separately with `upgrade`, which executes a trusted earlier revision.

## Launch

Use Node 22.14+ and Git on PATH. The plugin runs from source with no install, build, database or
credentials. `npm run --silent omc -- help` must print JSON listing `doctor`, `workflow`, `task`,
`status`, `plan`, `loop` and `research`. For `host`, also check `codex --version` and allow a loopback
listener on an OS-assigned port; the harness installs this checkout in a temporary Codex home. There is
no server to keep alive: each drive builds its own sandbox and removes it on exit.

## Doctor

Run this read-only check first if anything looks wrong.

```sh
node plugins/oh-my-codex/bin/omc.mjs doctor
```

Require exit 0, the real checkout path in `workspace`, the [package version](../../../package.json) in
`plugin`, a Git version and no unexplained `settings.warnings`. A personal profile can appear here.
Keep this output local. The helper repeats the check with clean settings in every sandbox and requires
an empty `status` before it changes anything, so a doctor failure there names `bin/omc.mjs doctor` as
the last step. Only the host journey proves that a running Codex thread can use the tools.

## Drive

```sh
./.agents/skills/verify-oh-my-codex/verify.mjs workflow     # one journey
./.agents/skills/verify-oh-my-codex/verify.mjs plan hooks   # several in parallel, one line each
./.agents/skills/verify-oh-my-codex/verify.mjs cli          # workflow plan loop research memory hooks, ~2 s
./.agents/skills/verify-oh-my-codex/verify.mjs all          # cli plus host, 30-70 s with machine load
./.agents/skills/verify-oh-my-codex/verify.mjs gate         # format, lint, knip, npm test, then all, ~1.5 min
```

Wait for the process to exit. Exit 0 means every target passed. A single target prints
`Evidence <proof.json>` first and `PASS <target>` last. Several targets each get a
`PASS|FAIL <target> <seconds> <evidence dir>` line as they finish, followed by a failing run's
output. `gate` keeps going after a failure, prints one line per step with the tail of each failing
log, and ends with `PASS|FAIL gate`. The host journey runs [test:codex](../../../test/codex-smoke.mjs),
so a separate `npm run test:codex` adds nothing.

A failure prints where to start:

- `FAIL <target> at <file>:<line>`: the assertion that failed, in verify.mjs or your repro module.
- The assertion message with actual and expected values.
- `Last step:` the last command with its exit status, then its stderr.
- `State:` a copy of the sandbox project and plugin data taken at the moment of failure.

Compare the last step's stdout in `proof.json` with the assertion, then read the saved state.

## Reproduce a problem

Turn a report into a repro module before changing code. It runs in the same kind of sandbox, records
the same proof and exits 1 when an assertion fails, so one file shows the bug (red) and the fix (green).

1. Write the module under `.oh-my-codex/evidence/`, which Git ignores. Assert the behavior the report
   expects. The shape looks like this; this example passes on the current code:

   ```js
   // .oh-my-codex/evidence/repro-resume-keeps-claim.mjs
   import assert from "node:assert/strict"

   export default ({ omc }) => {
     omc("workflow", { action: "start", key: "bug", nodes: [{ id: "a", prompt: "Check" }] })
     const [claim] = omc("task", { action: "claim", key: "bug" }).assignments
     omc("workflow", { action: "pause", key: "bug" })
     omc("workflow", { action: "resume", key: "bug" })
     assert.equal(omc("status", { key: "bug" }).running[0].id, claim.id)
   }
   ```

2. Run `./.agents/skills/verify-oh-my-codex/verify.mjs .oh-my-codex/evidence/repro-resume-keeps-claim.mjs`.
   Expect `FAIL` at your assertion. If it passes, the repro misses the bug. Change its inputs, not the code.
3. Fix the cause and rerun until `PASS`. Report both evidence directories.
4. Where the table lists a focused suite, port the repro into it. `fixture(t)` in
   [test/fixture.mjs](../../../test/fixture.mjs) offers `call` and `fire` with the same shapes.

The default export receives these helpers. Each command becomes a recorded step.

| Helper | What it does |
| --- | --- |
| `omc(tool, body)` | Runs `bin/omc.mjs <tool> -` as thread `verify` and returns the JSON. Throws on a nonzero exit. |
| `run(argv, stdin, exit = 0)` | Runs any Node entry point. Returns stdout, or stderr when `exit` is nonzero. |
| `hook(event, fields)` | Sends one Codex event to `bin/hook.mjs` for thread `verify` and returns the JSON reply. |
| `mcp(tool, args)` | Sends one `tools/call` to `bin/server.mjs` with `_meta.threadId` `verify`. Throws on `isError`. |
| `put(file, text)`, `read(file)` | Writes or reads a project file. |
| `capture(file, name)` | Reads a project file and copies it into the evidence directory. `put` then `capture` saves your own observations. |
| `cwd`, `env`, `cli`, `plugin` | The sandbox project, its environment, and the CLI and plugin paths that this run drives. |

Drive the plugin the way Codex does:

- The server only serves a thread that a hook has bound. Send
  `hook("UserPromptSubmit", { turn_id: "t1", prompt: "..." })` before the first `mcp` call, and pass the
  current `turn_id` with every later event of that turn.
- To act as another thread, set `env.CODEX_THREAD_ID` and restore it afterwards. `omc`, `hook` and `mcp`
  all use it, and each step records its `thread`.
- `env.CODEX_HOME` is the sandbox home itself. Profile settings go in `oh-my-codex/settings.jsonc`
  directly under it, after the helper's clean doctor check.

The module runs with the sandbox project as its working directory. Add `--keep` to explore the sandbox
after the run (see [Cleanup](#cleanup)).

## Compare against an earlier commit

`--rev <commit>` exports `plugins/oh-my-codex` and `package.json` from that commit into the sandbox
and drives the copy with the current journeys or repro module. Every run writes `transcript.json`:
each command with stdin, stdout, stderr and exit status, with sandbox paths, timestamps, digests and
generated IDs masked and JSON expanded to one value per line. Two runs of a CLI journey on the same code give
identical files, so a diff shows only behavior changes.

```sh
./.agents/skills/verify-oh-my-codex/verify.mjs --rev HEAD hooks workflow   # before: last commit
./.agents/skills/verify-oh-my-codex/verify.mjs hooks workflow              # after: working tree
git diff --no-index <before dir>/transcript.json <after dir>/transcript.json
```

An empty diff proves the CLI, hook and MCP replies stayed byte-identical. Otherwise each changed line
is an observable change to confirm as intended. A repro module under `--rev` shows whether a bug
already existed at that commit. `--rev` cannot drive `host`, which installs the checkout itself.
If another session may be editing the checkout, run `git diff -- plugins/oh-my-codex | shasum` before
and after the working-tree run and repeat the run when the hash changed.

## Add a journey for a new feature

1. Prototype the user path as a repro module. It must pass on the working tree and fail with `--rev`
   at a commit before the feature (`HEAD` while the feature is uncommitted). That proves it can fail.
2. Move its body into a function in [verify.mjs](verify.mjs) that uses the same helpers. Register it in
   `journeys` and, unless it needs Codex, in `groups.cli`.
3. Add `features/<name>.md` with the four sections of the other recipes, a row in the
   [feature map](features/README.md) and its source paths in the table above.
4. Run it twice and diff the two `transcript.json` files. Mask a new per-run value in `normal()`.
   Never weaken an assertion to stabilize the transcript.

## Evidence

Each run writes `.oh-my-codex/evidence/verify-<target>-<UTC time>-<random>/`, so names sort by time.

- `proof.json` holds `feature`, the checkout's `revision` and uncommitted `dirty` paths, the driven
  `subject` (`checkout` or the exported commit), `node`, ordered `steps` (argv, stdin, stdout, stderr,
  status, signal and `ms`), `passed`, `error`, `seconds` and `cleaned`.
- `transcript.json` holds the normalized steps for comparisons.
- The files named by each feature recipe sit beside them. `state/project` and `state/data` appear only
  after a failure.
- `gate` writes `gate-<UTC time>-<random>/gate.json` and one log per step.

Exercise public commands, the hook and MCP entry points that Codex spawns, and the actual host. Keep
mocks at the external provider boundary. The host test uses loopback model replies and checks real
hooks, tool responses, file effects and worker receipts. Report optional tools as exercised only when
the host summary confirms their operations. Check the observed error for a rejection and read the
resulting state back through a fresh process. For a dry run, compare the affected files, refs or
network requests before and after. Record what changed and what stayed untouched.

## Cleanup

The helper uses a unique project, home, plugin data directory and temporary files, so parallel runs
never share state. The host test closes its own listener and app server. The helper removes its
scratch directory in `finally`, including after a failure, once the state copy is saved. The evidence
directory stays. After exit, `proof.json` must show `cleaned: true` and its `scratch` path must be gone.

`--keep` leaves the sandbox in place and prints `Replay a call:`, a command that runs `bin/omc.mjs
status` inside it with the sandbox environment, and `Remove it: rm -rf <scratch>`. Edit the replay
command to call other tools. Remove each kept sandbox when finished. Its `proof.json` records
`cleaned: false`.

If interrupted, identify the exact process and the `scratch` path in this run's `proof.json` before
cleaning up. Never kill by name, reuse an active thread or remove shared project state.

## Helpers

[verify.mjs](verify.mjs) is the only helper: `verify.mjs [--keep] [--rev <commit>] <target>...` or
`verify.mjs gate`. A target is a journey, `cli`, `all` or a path to a repro module ending in `.mjs`.
Where executable scripts are unavailable, prefix the command with `node`. It resolves the checkout from
its own path and invokes the bundled CLI, hook and server entry points, the plan scaffolder or the
[Codex smoke harness](../../../test/codex-smoke.mjs). No global plugin install is needed.
