# Draft and reopen a plan

A user can prepare a draft, add a plan to the project list and reopen it without losing edits.

## Sub-features

- `plan-draft` creates only the planning draft.
- `plan-list` makes the plan visible by slug.
- `plan-resume` preserves an edit and identifies the inspected revision.

## How to get to it (user POV)

Use the bundled `ulw-plan` scaffolder with `--draft-only` for a draft or without it for
the plan skeleton. Use `omc status` to list plans and `omc plan -` to inspect one.

## Driving it with verify.mjs

Preconditions:

- The baseline is clean. The sample draft and plan are absent.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs plan` and check these steps.

- **Draft.** `scaffold-plan.mjs sample --clear --draft-only` creates a draft with an approval gate. No plan file or list entry appears.
- **Create.** `scaffold-plan.mjs sample --clear` keeps the draft and creates the plan. A fresh `omc status` lists `sample`.
- **Reopen.** The helper appends `Keep this user edit.` to the Markdown and runs the same command. Expect `exists` and compare `before-edit.md` with `plan.md`. Only the appended line and surrounding newlines should differ. The draft stays unchanged.
- **Inspect.** `omc plan -` with `{"action":"inspect","plan":"sample"}` returns the edited file's SHA-256 in `revision` and `approved: false`.

## Gotchas

- Never reset an existing plan to rerun this journey. Use a fresh drive.
- A skeleton can be inspected before review. To prove reviewer delivery, use [Codex integration](host.md).
