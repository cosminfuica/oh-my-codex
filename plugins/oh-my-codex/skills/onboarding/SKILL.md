---
name: onboarding
description: "Set up, resume a walkthrough, diagnose or demonstrate the Oh My Codex plugin when the user asks for an OMO walkthrough or installation check."
---

# Onboarding

## Reports from supplied evidence

Skip live checks and the setup checklist. Report only what each source shows for its project and thread. A total gives no breakdown. Identify unknowns. Present requested remedies, checks and examples separately as proposals.

## Interactive walkthrough

Resume from confirmed progress. Honor the user's latest choices and skips. For step-by-step guidance, give only the next action. Describe what the user should see, including every documented sign of success. Ask what actually happened and wait for a reply. If availability is unknown, make the action conditional. If a control is missing, ask what they see before suggesting another action.

## Live installation checklist

Call `omo_status` with `{"detail":"runtime"}`. Compare startup and current digests to the selected release when available. Flag mismatches before relying on the session. This public diagnostic proves neither workspace access nor hook trust. Older servers may lack it.

Call `omo_status` without arguments and check its workspace against the open project. Confirm `omo_role` with role `explore` and task_name `onboarding` returns the configured spawn preview. Inspect `omo_status` with detail `workers` for existing deliveries. Report the preview separately from actual launches. These reads require no API key or workspace writes.

For project memory readiness, the active Lead can call `omo_memory` with `{"action":"readiness"}` unless the user opted out. Report scope, effective permissions and blockers. Stop there by default. Never list notes, discover sessions or change settings during setup. If privacy settings cannot be read, resolve that with the user before proceeding.

Discover available tools locally for `oh_my_codex`, `_ast_grep`, `context7` and `grep_app`. Hidden or disabled integrations may be intentional. Distinguish discovery from execution. Run an external test only on request, using a fixed public query with no project data. AST search requires local ast-grep. Language operations require a suitable installed server and a trusted project.

If tools are hidden, use Codex tool discovery for `oh_my_codex`. If the thread is unbound, explain how to review the plugin in `/hooks` or Settings → Hooks and submit a fresh prompt. If Node is missing, report that requirement. From the project directory, `node "<plugin>/bin/omc.mjs" doctor` checks the installation. Resolve the plugin directory two levels above this skill directory. Never change trust or personal Codex settings automatically.

Show two examples suited to the project. Recommend `ulw` for an end-to-end change, `ulw-plan` for planning only, `ulw-execute` to run a named plan and `mass ulw` for dependent work. Explain that workflow state lives under `.oh-my-codex/` and notes use separate local Git storage. Nothing is pushed by setup.

## Optional saved walkthrough

For a one-off check keep the steps above read-only. Offer `onboarding start` only if the user wants to save progress. On a request to check progress use `omo_memory` with `{"action":"onboarding"}` in the intended project. Show the current stage, completed and skipped steps, and the exact returned choices. Resume an active walkthrough at that stage. Never act on a startup reminder alone.

Only on a direct choice use `{"action":"onboard","step":"start"}` or substitute the matching verb. For example, after `onboarding next workspace` use step `next` and explain the effective privacy settings. Walk through one stage at a time. Show how to check the workspace, understand privacy, try a workflow and optionally review project knowledge. Offer `skip` with the current stage name. Use `stop` to pause silently, `resume` to continue a stopped walkthrough and `complete` after the last stage. Explain that `reset` clears progress and `restart` begins again immediately. Neither changes notes or pending proposals. Setup never selects a file, exports a note or approves an import.

## Status and host controls

For a requested run walkthrough, use `omo_status` with its key as the owning Lead. Show active work, waiting and blocked reasons, the next action or hold, and any unresolved delivery. Distinguish a worker assignment from a top-level chat. Inspect exposed controls without opening personal history. Report absent operations and offline devices separately. Setup never pairs a device, sends a message or moves a thread.

On request use the same key with only `detail: "handoff"` or `detail: "feedback"` for a redacted local summary. Let the user inspect it. If the intended thread is unclear, have the user select it. Follow [delivery checks](../ulw-execute/references/delivery.md) for a separately authorized transfer. If no suitable control exists, leave the summary local and explain what remains manual.

## Optional project fact

Offer a preview only if wanted. The user can send `preview memory docs/testing.md` on its own to select one existing public project file. Follow [the memory review steps](../memory/SKILL.md) to show a single fact or use `understand` for up to four independently selectable candidates from the same file. Check each cited line and show source revisions, conflicts and recipients. Stopping here leaves the store unchanged. A proposal and its approval each require another direct user message. Never use `remember` or `reflect` to bypass review.

Keep a separately authorized [history lookup](../coding-agent-sessions/SKILL.md) read-only. For a durable fact, ask the user to select a public project file that independently supports it. Never create a transcript file or infer permission from setup, prior chats or automatic learning. Personal profiles, background imports and cross-device sync are unavailable.
