---
name: remove-ai-slops
description: "Remove generated-code clutter and weak tests from a specified diff or files while preserving observable behavior, on an explicit cleanup request."
---

# Remove accidental complexity

Before removing a lock, generation check, in-flight flag or retry guard, [model the competing events](../programming/references/tla.md). Remove the guard in a disposable copy and test the failing order on the real path. Keep it when the invariant depends on it.

Read [the classification rubric, gates and reporting format](references/cleanup.md) first. Use the [programming skill](../programming/SKILL.md) for language-specific behavior checks. Mutation probes must run in a disposable copy with a verified baseline. Keep a test unless a surviving check proves the same behavior on the same mutation.

Identify the user's target diff and baseline. Classify candidates before editing. Prefer evidence such as unreachable duplicates, wrappers forwarding unchanged parameters, unused generic options, catch-all error swallowing, comments narrating the diff, redundant conversions and mock tests that only assert implementation details. Keep domain boundaries, public compatibility and comments explaining hidden invariants.

For each behavior at risk, establish a meaningful regression check first. Try the test against a deliberately wrong outcome in an isolated fixture. Replace tests that check source wording or mocks with behavior checks before removing old coverage. Preserve format contracts where exact text really is the output.

Simplify in small coherent groups. Re-run affected tests and type checks after each group. Compare the resulting interface and diff to the original request, restore any lost safeguards and report which risks were explicitly left alone.
