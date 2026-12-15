---
name: give-me-tips
description: "Explain an OMO mode, give a Codex-specific usage example, or diagnose an Oh My Codex workflow when asked for tips."
---

# Explain the relevant feature

Identify the user's concrete task and choose one entry point. Give a copyable prompt, what will happen and the observable result. Inspect `omo_status` for a relevant existing run before recommending a restart.

- `ulw` handles a change through a real check. `ulw-loop` gives ordered goals and evidence checkpoints.
- `ulw-plan` writes one plan. `hyperplan` adds adversarial critique. `ulw-execute <slug>` runs its tasks.
- `mass ulw` schedules dependency-ordered work. `mass ulw research` adds source and claim verification.
- `init-deep` documents project conventions. `review-work` checks a result. `memory` manages project notes.

For an unrecognized keyword, distinguish ordinary text handled by a trusted hook from explicit plugin skills selected through Codex. Check [onboarding](../onboarding/SKILL.md) for installation problems. Avoid suggesting commands from other hosts.
