---
name: verify-oh-my-codex
description: "Verify Oh My Codex through the checkout CLI and a disposable Codex app-server session. Use after changing workflows, plans, goal loops, research, hooks, MCP, memory or worker dispatch, or when collecting reproducible behavior evidence."
---

# Verify Oh My Codex

Start at the repository root. Read the [feature map](features/README.md) and pick the
journeys affected by the change. Use the host journey for behavior that requires a
trusted thread, including worker delivery, planning guards and private memory.

## Launch

Use Node 22.14+ and Git on PATH. The plugin runs from source with no dependency
install, build, database or credentials. Start a fresh terminal session and run

```sh
npm run --silent omc -- help
```

Expect JSON listing `doctor`, `workflow`, `task`, `status`, `plan`, `loop` and `research`.
The process exits. Each drive starts its own instances and tears them down on exit.
For the host journey also check `codex --version` and allow a loopback listener on
an OS-assigned port. The harness installs this checkout in a temporary Codex home.

## Doctor

Run this read-only check first if anything looks wrong.

```sh
node plugins/oh-my-codex/bin/omc.mjs doctor
```

Require exit 0, the real checkout path in `workspace`, the [package version](../../../package.json)
in `plugin`, a Git version and no unexplained `settings.warnings`. A personal profile
can appear here. Keep this output local. The helper repeats the check with clean
settings and requires an empty `status` before making any changes in its project.
Only the host journey proves that a running Codex thread can use the tools.

## Drive

Run each relevant command in its own terminal or PTY. The helper uses ordinary pipes
for one-shot JSON requests. Each command covers the full recipe in its feature file.

```sh
./.agents/skills/verify-oh-my-codex/verify.mjs workflow
./.agents/skills/verify-oh-my-codex/verify.mjs plan
./.agents/skills/verify-oh-my-codex/verify.mjs loop
./.agents/skills/verify-oh-my-codex/verify.mjs research
./.agents/skills/verify-oh-my-codex/verify.mjs host
```

Wait for the process to exit. Require exit 0 and the matching `PASS` line. The first
`Evidence` line only names the destination. A nonzero exit means the journey failed.
Keep that run's evidence and diagnose the first unmet precondition or assertion.

## Evidence

Open the printed `proof.json` in the new journey directory under `.oh-my-codex/evidence/`.
Check `feature`, `root`, `passed`, `cleaned` and the ordered `steps`. Each command records
its argument vector, stdin when supplied, stdout, stderr, exit status and signal.
Compare the transcript with the neighboring files named by the recipe. Check the
observed error for a rejection and read the resulting state back through a fresh process.

Exercise public commands and the actual host. Keep mocks at the external provider
boundary. The host test uses loopback model replies and checks real hooks, tool
responses, file effects and worker receipts. Report optional tools as exercised only
when the host summary confirms their operations. For a dry run, compare the affected
files, refs or network requests before and after. Record what changed and what stayed untouched.

## Cleanup

The helper uses a unique project, home, plugin data directory and temporary files.
Parallel runs can reuse the fixture names safely. The host test closes its own
listener and app server. The helper removes its scratch directory in `finally`,
including on assertion failure. After exit, verify the recorded `scratch` path is gone
and the proof and snapshots still open. Keep the evidence directory.

If interrupted, identify the exact process and scratch directory from this run before
cleaning up. Never kill by name, reuse an active thread or remove shared project state.

## Helpers

[verify.mjs](verify.mjs) is the only helper. Where executable scripts are unavailable,
use `node .agents/skills/verify-oh-my-codex/verify.mjs workflow` with the desired journey.
It resolves the checkout from its own path and invokes the bundled CLI, plan scaffolder
or [Codex smoke harness](../../../test/codex-smoke.mjs). No global plugin install is needed.
