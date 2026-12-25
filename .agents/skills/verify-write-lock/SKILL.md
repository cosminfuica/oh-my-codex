---
name: verify-write-lock
description: "Check every order in which three writers can take the Oh My Codex write lock, and show any order that lets two in at once. Use after changing locked, acquire, release, lockBusy, busy, recoverLock, safePath or stat in plugins/oh-my-codex/lib/storage.mjs, when a caller hands new work to locked, or when a finished task, claim or thread update disappears from saved state."
---

# Verify the write lock

**Promise.** `locked()` in `plugins/oh-my-codex/lib/storage.mjs` lets only one live writer at a time into a lock.

**Harm.** When two writers get in, each saves the file it read earlier, so the second save erases the first and a completed task goes back to `running`.

[check.mjs](check.mjs) runs the real `locked()` and `lockBusy()`. It treats each file-system, clock and process call as one step and tries every order of steps for three writers. One of them can be killed at any step. It repeats each violation with real processes on a real directory.

| Scenario | Lock at the start | Clock |
| --- | --- | --- |
| `contend` | None, a new empty one, or one whose writer just died | Jumps 29 seconds once |
| `dead-owner` | Left an hour ago by a writer that died inside | Does not move |
| `empty-leftover` | Left an hour ago by a writer that died before its owner entry landed | Does not move |
| `stall` | None | Jumps an hour once, as when a laptop sleeps |

## See whether your change touches it

This check last matched the code at commit `36968ee`. From the repository root, show what changed since that commit:

```sh
git diff 36968ee -- plugins/oh-my-codex/lib/storage.mjs
```

| Covered code | What it decides |
| --- | --- |
| `locked`, `acquire`, `release` | How a writer takes the lock, checks that it is alone and gives the lock back |
| `busy`, `recoverLock` | When a writer may remove a lock that a dead writer left behind |
| `lockBusy` | Whether a tool call waits before it asks for the lock |
| `safePath`, `stat` | How the lock path is checked before a try |

Every caller of `locked` is covered as long as the work it passes is synchronous. An `async` function gives the lock back at its first `await`, and this check cannot see that. After you add or change a caller, read the work it passes:

```sh
grep -rnE '\b(locked|withWriter|withRunWriter|withCompletionLock)\(' plugins/oh-my-codex/lib
```

## Run it

```sh
./.agents/skills/verify-write-lock/check.mjs
```

It takes about 15 seconds on macOS or Linux with Node 22.14 or later. It installs nothing and uses no network. To check another copy of the file, pass its path.

`PASS` means that no order lets two writers in, or that the check caught a deliberately broken copy. Exit 0 means that every line passed.

## Judge a FAIL

Use the first entry that matches the output.

1. **`locked() now uses ...`** The code makes a call that the check does not know. This is a gap in the model. Describe the call in `calls` the way a real directory behaves, then rerun.
2. **`NOT CONFIRMED with real processes`** If a step "gave" a different answer, a real directory disagrees with the model. The model is wrong. Correct `calls`. If "no replay can force" the step, the order is still possible. Treat it as a bug.
3. **`Two writers inside`** The code has a bug. Fix `lib/storage.mjs`, or report the printed steps when a fix is out of scope. Keep the promise and the scenarios as they are.
4. **A failed variant** Its guard moved, or something else now does the same job. Follow the next section.

## Update it after an intended change

1. Compare the new code with `calls`, `attempt` and `variants` in `check.mjs`. One call in the code stays one step in the check.
2. If a variant is not caught or its guard moved, replace it with one that removes the guard now in the code. Name the scenario that catches it.
3. Rerun. Then break the new code once by hand and confirm a `FAIL`.
4. Put the new commit in [the sync line](#see-whether-your-change-touches-it) only after you have confirmed that the check describes the code at that commit.

## What a pass does not cover

- Plugin processes that still run code from before `acquire`. They go in without checking that they are alone. Beside them, the lock is safe only while no leftover lock or pause reaches 30 seconds. Keep the 30-second limit in `recoverLock` for them, because this check passes without it.
- More than three writers, more than one killed during the run, or more than one clock jump.
- Windows and network drives. The check follows POSIX rules for a local directory.
- How long a writer waits, the `Busy` error, and two locks taken in opposite orders.
- A dead writer's process ID that another program now uses. That lock stays busy.
- `lib/native/ulw-loop/state-lock.mjs`, which is a separate lock.
