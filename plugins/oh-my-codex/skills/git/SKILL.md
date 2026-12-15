---
name: git
description: "Handle explicit OMO Git work such as scoped commits, conflict resolution, worktree isolation or history analysis."
---

Use current Codex tools, permissions and project instructions. Resolve skill-relative scripts from the installed skill directory and run them through the host shell. Follow the repository’s tools and conventions when they differ. Never install software, stage, commit, publish, message others or change settings without authorization.

# Git

Use current repository and user instructions for git policy. Each command below runs through the Codex shell with `git` as its executable.

Local git: state, commits, worktrees, base sync, history rewrite, push, history questions. Anything on GitHub itself (pull requests, checks, issues, merging) is the `github` skill; hand it the head SHA you pushed.

## Local execution

Use explicit git commands via the Codex shell with the repository root as the working directory. Check each result before its dependents. Wait for long operations through the host's session tools.

- **A ref is usable only after this clone has it.** Fetch the exact ref (`git fetch origin <branch>`, `refs/pull/<n>/head`), then `git rev-parse --verify '<ref>^{commit}'` before it is checked out, diffed or merged. A SHA from a message or another machine is not here until fetched.
- Two git commands that write to one worktree never run at the same time: the second dies on `index.lock`.
- Keep output small: `--stat` or `--name-only` first, then the one file.

## Reading state

`status --short --branch` gives the upstream and ahead/behind. `symbolic-ref --short refs/remotes/origin/HEAD` names the default branch, so never guess `main` or `master`. `log -15 --format='%h %s'` shows the message style. `git diff A..B` compares the two tips, including what A gained since they split; `git diff A...B` shows only B's side since the merge base.

## Commits

1. Message style comes from the log: language, casing, prefix. Conventional Commits only where the log uses them.
2. One commit per behavior that could be reverted alone, with its tests. Generated files travel with the source that produced them.
3. **Stage the paths you name.** `git add -A`, `git add .` and `commit -a` are for a worktree you created in which every change is yours; anywhere else they sweep in someone else's work.
4. Hooks run. `--no-verify` needs the user's word.
5. Commit under the repository's configured identity. If none is configured, report it; never invent one with `-c user.name=`.
6. Report hashes, subjects and what is still uncommitted.

## Worktrees

- One task, one worktree on its own branch: fetch, then `git worktree add -b <branch> <path> origin/<base>`. Read `git worktree list` first; a branch checked out elsewhere cannot be checked out or force-moved here.
- **No `git stash` where worktrees share a repository.** The stash belongs to all of them, and a `stash pop` in the wrong one drops foreign changes into your tree. Park work as a commit on your branch.
- Remove what you added (`git worktree remove <path>`, then the branch) once its work is merged or abandoned.

## Syncing with the base, rewriting, pushing

- Follow the repository's rule for merge versus rebase. Without one, merge the base into a branch that is already pushed and rebase only unpushed work.
- Preview first: `git merge-tree --write-tree --name-only HEAD origin/<base>` exits 1 and lists the conflicted paths without touching the tree.
- A merge that stops on a conflict exits 1, so check the exit code and merge state, list the paths with `git diff --name-only --diff-filter=U`, and resolve each by reading both sides. A generated file, bundle or lockfile is regenerated from the resolved sources, never picked with `--ours` or `--theirs`.
- **Never push while a merge or rebase is in progress.** Before every push, `git status` shows no operation in progress and no unmerged paths, and the checks that passed ran on this exact HEAD.
- Never rewrite `main`, `master`, `dev` or a release branch. On your own pushed branch use `--force-with-lease`, never `--force`.
- Fixups: `git commit --fixup=<hash>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base>`. A rebase gone wrong: `git rebase --abort` first, reflog after.
- `reset --hard` and `clean` destroy uncommitted work: run them only in a tree whose `status` you just read.
- After an authorized push, read the remote head back with `git ls-remote`. Compare its SHA to the local tip and give that exact SHA to the GitHub workflow. Recheck the head and required checks before any authorized merge.

## History questions

`log -S` (a string's count changed), `log -G` (a diff line matches), `blame -L a,b -- file`, `log --follow -- file`, `bisect` with a deterministic test and known good and bad commits, `reflog` for local movement. Answer with the commit hash, subject and path that prove it, and say what stays unproven.
