---
name: give-me-tips
description: "Explain an OMO mode, give a Codex-specific usage example, or diagnose an Oh My Codex workflow when asked for tips."
---

# Explain the relevant feature

Identify the user's concrete task and choose one entry point. Give a copyable prompt, what will happen and the observable result. For advice alone, describe checks without running them. In a live diagnosis, inspect `omo_status` before recommending a restart.

For a resume request, fill in known details and keep the checks inside the copyable prompt.

> In [original project and workspace], match [plan] and run key [key] in `omo_status`. Verify ownership and confirm prior workers have stopped in the host. Stop if anything is unresolved. Resume only that key and its unfinished scope. Run [task-specific check] and show the result. Before counting a standard checkpoint complete, require current evidence and fresh independent reviewer approval for this attempt. Show the checked plan row and matching ledger entry or explain what is missing. Name the next task or blocker.

- `ulw` handles a change through a real check. `ulw-loop` gives ordered goals and evidence checkpoints.
- `ulw-plan` writes one plan. `hyperplan` adds adversarial critique. `ulw-execute <slug>` runs its tasks.
- `mass ulw` schedules dependency-ordered work. `mass ulw research` adds source and claim verification.
- `init-deep` documents project conventions. `review-work` checks a result. `memory` manages project notes.

For an unrecognized keyword, distinguish ordinary text handled by a trusted hook from explicit plugin skills selected through Codex. Check [onboarding](../onboarding/SKILL.md) for installation problems. Avoid suggesting commands from other hosts.
