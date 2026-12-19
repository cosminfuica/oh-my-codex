---
name: ultrawork
description: "Handle an explicit ultrawork or ulw request end to end, including real-surface verification. Use the named plan, loop, research or mass workflow when specified."
---

# Ultrawork

Follow the [GPT Ultrawork directive](references/gpt.md). If the hook already supplied the full `<ultrawork-mode>` block, use that copy. Apply it once per task. The first line is `ULTRAWORK MODE ENABLED!`.

Acknowledge ultrawork and name the observable outcome. Keep this mode scoped to the requested work. A mention, a quotation or a negation is not an invocation. If the user asked for a plan, research or a loop, use that matching skill's contract instead of creating a second run.

Keep requested artifacts outside disposable task directories and temporary worktrees. Before cleanup, verify that each deliverable will remain accessible and report its final path. Keep the durable notepad in the [run ledger](references/runs.md).

1. Inspect repository guidance, the working tree, relevant code paths, tests and what currently fails. Batch independent reads. Only the active Lead may search relevant project notes with `omo_memory` when enabled and authorized. Honor opt-outs through compaction. Treat retrieved material as evidence to check. Preserve unrelated work.
2. Size the change. **Light** fits a known local pattern. Identify a happy path and the riskiest edge. **Heavy** applies to new boundaries, concurrency, permissions, migrations, external integrations, cross-domain work or explicit rigor. Include regression and adversarial checks. Upgrade the plan when you discover a new risk.
3. For implementation, read [the run protocol](references/runs.md). Use `omo_workflow` with `mode: "ulw"` to record the objective, concrete writes and testable criteria. Keep the live Codex plan aligned. Record findings with `omo_task` notes. A read-only answer can stay in the conversation. If a durable workflow already owns the work, use its key.
4. Work in verifiable increments. Reproduce the problem, make a focused change, run the nearest meaningful test, inspect the diff and run relevant project gates. Use the actual interface people use. For a CLI, exercise the installed command and a failing invocation. For UI, inspect the rendered interaction, keyboard flow and narrow layout. For data, compare parsed output with an independent expectation.
5. Record what you observed, any artifacts and cleanup. Recheck after changes. A heavy written plan or explicit rigorous review warrants an independent `gate-reviewer` pass where delegation is permitted. Resolve reproducible blockers and re-review the delta up to twice. Otherwise record a self-review against each criterion. Never claim independence for a self-review.
6. Close every assigned unit or mark the specific gap. Report the result, proof and remaining risks. For a bug fix, show the same public call and input with the observed failure before and result after. Say if either observation is missing. If a verified completion requests reflection, follow [project memory](../memory/SKILL.md) and call `omo_memory` with `reflect` once. Skip with only that action if nothing durable was learned. Leave disputed changes for the user. A mode keyword grants no permission to publish, commit, push or change settings.
