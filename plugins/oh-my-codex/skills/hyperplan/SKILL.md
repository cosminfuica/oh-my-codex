---
name: hyperplan
description: "Pressure-test a plan with independent perspectives, cross-critique and a revised proposal when the user requests hyperplan or adversarial planning."
---

# Hyperplan

Use this for an explicit adversarial planning request. The lead runs three independent rounds and hands the surviving findings to a separate planner. Stay inside the [planning boundary](../ulw-plan/SKILL.md). No product changes. Say `HYPERPLAN MODE ENABLED!` once. Restate the request in one neutral sentence and track the phases in the live plan.

Read [the round templates](references/debate.md) and [Codex agent dispatch](../ultrawork/references/agents.md). Use actual named, read-only Codex agents for the five roles. Translate each marker below into an `omo_role` request. Send its `spawn` and confirm each handle separately with `omo_status` detail `workers`. Keep each handle only while its assignment remains active. Wait for the expected result and verify it before the next round. Batch to the available capacity. When a handle retires, use a fresh confirmed worker in the same role if allowed. Provide the original brief, that role’s prior public position and the complete material for the current round. Disclose lost context. Never retry a refusal or a cancelled assignment. Report a missing role or round explicitly and leave the corresponding conclusion open. When agents are unavailable, label any local critique as a single-context review.

1. Give each member the same facts, constraints, original user request and scope. Use `[omo:skeptic]` to challenge assumptions, `[omo:validator]` to demand reproducible evidence, `[omo:researcher]` to check external constraints, `[omo:architect]` for system boundaries and `[omo:creative]` to remove avoidable constraints. Use `unspecified-low` for the skeptic, `unspecified-high` for the validator and architect, `visual-engineering` for the creative role and `deep` for the researcher. If `deep` is unavailable, report the missing researcher and continue with the other four. Never replace a denied assignment.
2. Collect independent findings before revealing anyone else's answer. Require concrete evidence or a testable falsification condition. Assign stable ids by author.
3. Send everyone the full first-round bundle. Each member challenges other members' findings, never their own. Require an actual failure case or evidence for each attack.
4. Group objections by claim and return them to its author. Require a defense with evidence, a stronger reformulation, or a concession. Preserve what changed and why.
5. The lead verifies disputed facts, removes conceded claims and distills the insight bundle using the template. Keep constraints, decisions with reasons, risks with mitigations, open owner decisions and provenance counts distinct.
6. Hand the entire bundle to a fresh planning context using the rubric. It must return an executable plan or identify the decisions blocking it. Wait for the result. Present the approach and handle the [ulw-plan approval and review gates](../ulw-plan/SKILL.md) in the lead before writing the full plan. Neither a debate nor the planner's reply grants execution permission.
7. Release the workers through available host controls, including on interruption. Report the plan, meaningful dissent, assumptions and unresolved questions without claiming a missing round.
