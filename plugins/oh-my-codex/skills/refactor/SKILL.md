---
name: refactor
description: "Plan and perform an OMO behavior-preserving refactor or migration with consumer mapping, scoped changes and regression checks."
---

# Refactor from a contract

If calls or events can overlap, [model the original ordering](../programming/references/tla.md) and preserve its invariants through the refactor. Verify a replacement library against the target version's official API and the actual callers.

Read [the codemap and verification templates](references/codemap.md). Build the impact map before editing any public symbol. Use [LSP](../lsp-setup/SKILL.md) and [structural search](../ast-grep/SKILL.md) for references and previews where available.

Define the behavior to preserve and any approved breaking change. Identify public entry points, implementation, adapters, callers, serialized names, tests, configuration and documentation. Verify the highest-risk references using [language tools](../lsp-setup/SKILL.md) or [structural search](../ast-grep/SKILL.md). Include dynamic loading and strings missed by a symbol rename.

Make a characterization test pass on the current implementation. Capture output for a representative input, an empty boundary and a failure. Record baseline failures. Change one seam at a time, keeping both sides buildable where possible. Separate moves from semantic edits so each diff is reviewable. Preserve any existing user edits. Where delegation is allowed, separate independent consumer groups by write scope under a shared contract. Otherwise handle each group locally.

After each step run the affected tests, then compare observed behavior to the baseline. Verify remaining references are intentional, exercise real consumers and remove compatibility code only when migration is established. Describe any residual compatibility window or rollback requirement.
