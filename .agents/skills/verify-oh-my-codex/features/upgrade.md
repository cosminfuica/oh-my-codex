# Rehearse an upgrade and rollback

## Sub-features

- Resume a paused claim with the checkout CLI. Check the original attempt, project note, revision and proof.
- Reject a damaged run without rewriting it, restore compatible state and finish with the earlier CLI.

## How to get to it (user POV)

Follow [Upgrade and rollback](../../../../docs/operations.md#upgrade-and-rollback) for an installation.
Use this release rehearsal to test compatibility in a disposable project first.

## Driving it with verify.mjs

Choose a trusted previous release commit available locally. Its code executes on your machine.
The checkout must have a different plugin version. With Node, Git and tar available, run
`node .agents/skills/verify-oh-my-codex/verify.mjs --rev <trusted-commit> upgrade` from the checkout.

Inspect `paused.json` and the doctor versions in `proof.json`. The candidate must reject one malformed
resume with exit 1. The earlier CLI must then complete the restored claim. Check that `draft.txt`
contains both edits and `cleaned` is true.

## Gotchas

The rehearsal runs separately from `all` and `gate`. It restores only the disposable project state and
plugin data. A preserved capture is historical evidence. Recheck it before using it for new work.
Check marketplace installation, hook trust and the server in a fresh thread separately.
