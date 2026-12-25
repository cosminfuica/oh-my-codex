# Rehearse an upgrade and rollback

A user can pause work on an older version, continue it with this checkout and return to the older version. The claim, project note, proof and later edits survive both moves.

## Sub-features

- `upgrade-resume` continues a paused claim with the checkout CLI and keeps the original attempt, project note, revision and proof.
- `upgrade-rollback` rejects a damaged run without rewriting it, restores compatible state and finishes with the earlier CLI.

## How to get to it (user POV)

Follow [Upgrade and rollback](../../../../docs/operations.md#upgrade-and-rollback) for an installation.
Use this release rehearsal to test compatibility in a disposable project first.

## Driving it with verify.mjs

Preconditions:

- A trusted previous release commit is available locally. Its code executes on your machine.
- The checkout has a different plugin version. Node, Git and tar are available.

Run `node .agents/skills/verify-oh-my-codex/verify.mjs --rev <trusted-commit> upgrade` from the checkout and check these steps.

- **Pause.** The earlier CLI saves a note, claims a task, records proof and pauses. Inspect `paused.json` and the first doctor version in `proof.json`.
- **Upgrade.** The checkout reports a different doctor version and resumes the same attempt with its note and proof.
- **Reject damage.** The checkout refuses one malformed run with exit 1 and leaves the file as it was.
- **Roll back.** The earlier CLI completes the restored claim. `draft.txt` contains both edits and `cleaned` is true.

## Gotchas

The rehearsal runs separately from `all` and `gate`. It restores only the disposable project state and
plugin data. A preserved capture is historical evidence. Recheck it before using it for new work.
Check marketplace installation, hook trust and the server in a fresh thread separately.
