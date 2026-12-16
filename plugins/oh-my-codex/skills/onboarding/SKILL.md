---
name: onboarding
description: "Set up, diagnose or demonstrate the Oh My Codex plugin when the user asks for an OMO walkthrough or installation check."
---

# Check the local installation

Call `omo_status` without arguments and check its workspace against the open project. Confirm `omo_role` with role `explore` and task_name `onboarding` returns the configured spawn preview. Inspect `omo_status` with detail `workers` for existing deliveries. A preview is not a launch. These reads require no API key or workspace writes. Do not list notes or examine past conversations during onboarding.

Check discovery of `oh_my_codex` (one workspace reader, eight workflow tools and six language tools), `_ast_grep` (three local tools), `context7` (two documentation tools) and `grep_app` (one public code search tool). Discovery runs locally. A hidden or disabled integration may be intentional. Distinguish discovery from execution. Run an external test only on request, using a fixed public query with no project data. AST search requires local ast-grep. Language operations require a suitable installed server and a trusted project.

If tools are hidden, use Codex tool discovery for `oh_my_codex`. If the thread is unbound, explain how to review the plugin in `/hooks` or Settings → Hooks and submit a fresh prompt. If Node is missing, report that requirement. From the project directory, `node "<plugin>/bin/omc.mjs" doctor` checks the installation. Resolve the plugin directory two levels above this skill directory. Never change trust or personal Codex settings automatically.

Show two examples suited to the project. Recommend `ulw` for an end-to-end change, `ulw-plan` for planning only, `ulw-execute` to run a named plan and `mass ulw` for dependent work. Explain that workflow state lives under `.oh-my-codex/` and notes use separate local Git storage. Nothing is pushed by setup.
