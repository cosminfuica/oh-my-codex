# Save and find a project note

A user can save a short fact about a project and find it from a later thread. The note shows when its source file has changed. Notes stay in the plugin's data directory, outside the project.

## Sub-features

- `memory-save` stores a note with the hash of its source file.
- `memory-find` returns the note to a later thread that searches for its tag.
- `memory-stale` flags a note whose source changed and leaves it out of search.
- `memory-guard` holds a conflicting update for review and refuses a credential.
- `memory-forget` removes the note from `read`, `list` and `search`.

## How to get to it (user POV)

Ask Codex to remember something for this project. The lead calls `omo_memory`. In a terminal
with `PLUGIN_DATA` set, use `omc memory '<JSON>'` with the actions `readiness`, `remember`,
`search`, `read`, `list` and `forget`.

## Driving it with verify.mjs

Preconditions:

- The baseline is clean, so the project has no notes. The helper writes the source file `testing.md`.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs memory` and check these steps.

- **Save.** `readiness` reports `ready: true`. `remember` stores `checks` with the source `testing.md` and the tag `release`, and returns `changed: true`.
- **Find.** The thread `later` searches for `release` and gets the note. `read` reports `stale: false` and the SHA-256 of `testing.md`. The helper saves that reply as `note.json`.
- **Change the source.** After an edit to `testing.md`, `read` reports `stale: true` and the same search returns no matches.
- **Update.** `remember` with new text returns `changed: false` and `reason: conflict`. `read` still returns the original text.
- **Refuse.** A note with a GitHub token exits 1 with `Remove credentials`. `list` still shows only `checks`.
- **Forget.** `forget` returns `changed: true`. `read` then exits 1 with `Unknown memory key`, `list` is empty and the project contains only `testing.md`.

## Gotchas

- The CLI cannot approve a held update. That takes the user's exact `approve memory <id>` in a Codex lead turn.
- `forget` keeps the text in the store's local Git history. Do not report it as erased.
- Recall at the start of a thread, worker access and learning from verified work need the [host journey](host.md).
