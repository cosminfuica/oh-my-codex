---
name: git
description: "Handle explicit OMO Git work such as scoped commits, conflict resolution, worktree isolation or history analysis."
---

Use current Codex tools, permissions and project instructions. Resolve skill-relative scripts from the installed skill directory and run them through the host shell. Follow the repository’s tools and conventions when they differ. Never install software, stage, commit, publish, message others or change settings without authorization.

# Git

Use current repository and user instructions for git policy. Run only the operations the user authorized. A request to inspect, plan or prepare a change leaves the index, refs and history intact. Fetch only with authorized network access. The recipes below never grant permission to commit, push, rewrite history, discard changes, remove worktrees or delete branches.

Local git: state, commits, worktrees, base sync, history rewrite, push, history questions. Anything on GitHub itself (pull requests, checks, issues, merging) is the `github` skill; hand it the head SHA you pushed.

## Local execution

Use explicit git commands via the Codex shell with the repository root as the working directory. Check each result before its dependents. Wait for long operations through the host's session tools.

- **A ref is usable only after this clone has it.** Fetch the exact ref (`git fetch origin <branch>`, `refs/pull/<n>/head`), then `git rev-parse --verify '<ref>^{commit}'` before it is checked out, diffed or merged. A SHA from a message or another machine is not here until fetched.
- Two git commands that write to one worktree never run at the same time: the second dies on `index.lock`.
- Keep output small: `--stat` or `--name-only` first, then the one file.

## Reading state

For a preview, first list each change by path and known owner. Label each edit as staged (HEAD to index) or unstaged (index to working tree), even when both affect one line. List untracked files separately.

Then show the proposed patch against HEAD and what must stay untouched. Explain where selecting a whole path or hunk would include unrelated work. Review the isolated diff before changing the index or committing.

`status --short --branch` gives the upstream and ahead/behind. `symbolic-ref --short refs/remotes/origin/HEAD` names the default branch, so never guess `main` or `master`. `log -15 --format='%h %s'` shows the message style. `git diff A..B` compares the two tips, including what A gained since they split; `git diff A...B` shows only B's side since the merge base.

## Commits

1. Message style comes from the log: language, casing, prefix. Conventional Commits only where the log uses them.
2. One commit per behavior that could be reverted alone, with its tests. Generated files travel with the source that produced them.
3. **Stage the paths you name.** `git add -A`, `git add .` and `commit -a` are for a worktree you created in which every change is yours; anywhere else they sweep in someone else's work.
   Check `git diff --cached` for pre-existing staged changes before staging and review the exact proposed commit afterwards. A plain commit includes the entire index. If foreign staged work exists, isolate the authorized change. Use `git commit --only -- <paths>` only when all working-tree changes on those paths belong in the commit. If hunks are mixed, preserve them and resolve scope before committing.
4. Hooks run. `--no-verify` needs the user's word.
5. Commit under the repository's configured identity. If missing, stop and report it. Follow the user's and repository's attribution rules. Preserve existing authorship on rewrites. Never invent a co-author, sign-off or product trailer.
6. Verify author, committer and trailers on the resulting commit. Report hashes, subjects and what is still uncommitted.

### Requested co-author credit

Only when the user explicitly requests a co-author and supplies or selects the exact `Name <email>`, pass that single value as `$identity` to the [attribution helper](scripts/attribution.mjs). A request to commit alone gives no consent to add credit. Run from the worktree using the installed skill directory as `$skill`. Use a fresh output file and stop on any error.

```sh
node "$skill/scripts/attribution.mjs" --add-co-author "$identity" < message > candidate
node "$skill/scripts/attribution.mjs" --verify-co-author "$identity" < candidate
```

Review the candidate. Adding the same credit twice preserves the original. Verification requires exactly one matching Git trailer and exits silently on success. After a separately authorized commit, pipe `git log -1 --format=%B "$sha"` into the same verification command. Report any discrepancy without rewriting history.

Both operations stop on `oh_my_codex.attribution: false`, invalid settings or conflicting credit for the same email. Use a plain UTF-8 message with consistent LF or CRLF endings. The helper does not handle patch emails, change authorship, install hooks, sign off or commit.

## Worktrees

- One task, one worktree on its own branch: fetch, then `git worktree add -b <branch> <path> origin/<base>`. Read `git worktree list` first; a branch checked out elsewhere cannot be checked out or force-moved here.
- **No `git stash` where worktrees share a repository.** The stash belongs to all of them, and a `stash pop` in the wrong one drops foreign changes into your tree. Leave work intact unless the user authorized a separate commit.
- For explicitly requested cleanup, check for uncommitted and unmerged work first. Remove only the named, task-owned resources within that scope.

## Syncing with the base, rewriting, pushing

- Follow the repository's rule for merge versus rebase. Without one, merge the base into a branch that is already pushed and rebase only unpushed work.
- Preview first: `git merge-tree --write-tree --name-only HEAD origin/<base>` exits 1 and lists the conflicted paths without touching the tree.
- A merge that stops on a conflict exits 1, so check the exit code and merge state, list the paths with `git diff --name-only --diff-filter=U`, and resolve each by reading both sides. A generated file, bundle or lockfile is regenerated from the resolved sources, never picked with `--ours` or `--theirs`.
- **Never push while a merge or rebase is in progress.** Before every push, `git status` shows no operation in progress and no unmerged paths, and the checks that passed ran on this exact HEAD.
- For an owned run, [checkpoint the push](../ulw-execute/references/delivery.md) before sending. Verify the destination remote, branch, expected old tip and exact local SHA again. If interrupted, inspect the remote before any retry.
- Never rewrite `main`, `master`, `dev` or a release branch. On your own pushed branch use `--force-with-lease`, never `--force`.
- Fixups: `git commit --fixup=<hash>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base>`. A rebase gone wrong: `git rebase --abort` first, reflog after.
- `reset --hard` and `clean` destroy uncommitted work: require explicit authorization for the exact losses after inspecting the current tree.
- After an authorized push, read the remote head back with `git ls-remote`. Compare its SHA to the local tip and give that exact SHA to the GitHub workflow. Recheck the head and required checks before any authorized merge.

## History questions

`log -S` (a string's count changed), `log -G` (a diff line matches), `blame -L a,b -- file`, `log --follow -- file`, `bisect` with a deterministic test and known good and bad commits, `reflog` for local movement. Answer with the commit hash, subject and path that prove it, and say what stays unproven.
