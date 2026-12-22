---
name: review-work
description: "Audit an implemented change against its original requirements with OMO real-surface QA and a focused gate review. Use for an explicit review-work or completion review request."
---

# Gate review

For changes to queues, locks, retries or shared state across awaits, [check event order](../programming/references/tla.md). Trace cancellation and ownership. Verify a failing order against the implementation. Check the original invariants, the explored schedules and any missing states. Flag missing coverage or a weakened invariant.

Read [the manual QA matrix and gate rubric](references/review.md). Review only the requested change. Reuse earlier artifacts only if the underlying files and relevant execution context are unchanged. Keep one independent gate reviewer when delegation is allowed.

Recover the agreed outcome, constraints and acceptance criteria. Inspect the base, staged and unstaged diffs, new files, directly affected callers, tests and user documentation. Record any pre-existing failures separately. Review-only requests remain read-only.

Run the most faithful safe user journey in an isolated fixture. Try invalid inputs, stale cache, dirty state, empty data and false success after a failed dependency when relevant. Inspect the observable effect as well as the exit code. Record commands, observed values and cleanup. For UI include [visual QA](../visual-qa/SKILL.md).

For a bound independent checkpoint, follow [Codex agent dispatch](../ultrawork/references/agents.md). The lead claims the unit first and records evidence from the final outputs before dispatch. Keep reviewer notes outside the captured files and declared writes. When permitted, request `gate-reviewer` from `omo_role` with the current `omo_status` running entry's `reviewPrefix` followed by a unique suffix as `task_name`, plus `task`. On named hosts send the returned `spawn` and verify the handle in `omo_status` detail `workers`. Calling `omo_role` alone only previews the instructions.

Give the reviewer the goal, criteria, evidence, changed surface and a request to reproduce the strongest counterexample. Verify every concern. A blocker should name the failed criterion, triggering conditions, location, observable impact and a reproducer. Distinguish product defects from harness failures. A missing second reviewer leaves an independent review INCONCLUSIVE. Label self-review separately. Require a fresh affirmative verdict observed at `SubagentStop` for the same attempt, outputs and evidence. Re-run affected QA and review after any change. An external CLI report cannot attest a bound review.

Report findings in severity order, then residual risk and unverified checks. Confirm only criteria with evidence. During an authorized fix cycle, recheck changed criteria and regressions with a fresh reviewer for up to two additional rounds. When a blocker survives, give its last reproduction.
