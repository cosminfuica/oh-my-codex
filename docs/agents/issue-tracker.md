# GitHub Issues

Track issues and specs in `cosminfuica/oh-my-codex`. Before filing the first
issue in a session, verify the target with `gh repo view --json nameWithOwner`.
If it differs, confirm the destination with the user.

**PRs as a request surface: no.**

## Working with issues

- Publish a ticket or spec with `gh issue create --title "..." --body-file -`.
- Fetch a ticket with `gh issue view <n> --json number,title,body,labels,comments`.
- List open tickets with `gh issue list --state open`. Filter with `--label`.
- Change labels with `gh issue edit <n> --add-label ...` or `--remove-label ...`.
- Explain the outcome with `gh issue comment <n> --body "..."` before `gh issue close <n>`.

## Relationships

Use `gh issue create --parent <parent>` for a child or
`gh issue edit <parent> --add-sub-issue <child>` for an existing issue.
Record blockers with `gh issue edit <child> --add-blocked-by <blocker>`.
A ticket is unblocked when every blocker is closed.

If native relationships are unavailable, list children in the parent's
task list and start the child body with `Part of #<parent>` and, when
needed, `Blocked by: #<n>`.

## Wayfinder

Use a `wayfinder:map` issue and child tickets labelled `wayfinder:research`,
`wayfinder:prototype`, `wayfinder:grilling` or `wayfinder:task`. In map order,
pick the first open, unassigned child with no open blockers. Claim it with
`gh issue edit <n> --add-assignee @me`. On resolution, comment, close the
ticket and link the decision under `Decisions so far` in the map.
