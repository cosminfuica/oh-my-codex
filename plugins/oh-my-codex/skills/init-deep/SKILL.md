---
name: init-deep
description: "Generate or refresh a hierarchical AGENTS.md knowledge base when the user asks for init-deep or project onboarding guidance for coding agents."
---

# Map the project before writing guidance

From the repository root run `node "<this skill>/scripts/inventory.mjs"`. It measures tracked source bytes, lists existing guidance and scores directories. For non-Git or untracked work inspect the actual file tree separately. Read the root guidance, manifests, CI and a representative implementation and test before drawing conclusions.

Below four estimated 400 KiB chunks, inspect inline. Otherwise divide the tree into coherent subtrees. Use [mass-ulw](../mass-ulw/SKILL.md) when helpful. Keep scanners read-only, reduce their reports per domain and give each writer a disjoint directory. Assign the root document to one editor.

Use the [native scoring matrix and templates](references/guidance.md). The inventory scores file count, subdirectories, code ratio, module boundaries and configuration. Add two points for more than 30 symbols, two for more than ten exports and three for more than twenty inbound references where measured. The root always merits guidance. Above 15 include a local guide, at 8–15 require a distinct workflow, and otherwise prefer the parent. Respect a user-specified depth. Avoid generating instructions in vendored or generated trees.

Preserve correct instructions and local exceptions. The root guide should locate the main entry points, show verified build and test commands, identify hidden constraints and explain where work belongs. A child guide contains only its differences. Check every path and runnable example against the actual working directory. Re-read parent and child together for contradictions.

For a requested refresh snapshot, run the script with `--snapshot local` or `--snapshot committed` to record `.oh-my-codex/init-deep.json`. These labels record intended use only. An initial repository without a commit supports inventory only. Leave its snapshot pending until it has a real baseline. Keep the requested scope and leave Git configuration, commits and publication to the user's instructions.
