# Three rounds of adversarial planning

Send the same neutral first-round brief to every member in an independent context. Keep the role rubric loaded by the dispatch hook.

## Round 1

```
<hyperplan-round-1-task>
The user's planning request:
<user-request>
[restate the user's request verbatim]
</user-request>

YOUR TASK (Round 1 - Independent Analysis):
Apply your adversarial role to this request. Produce 3-7 numbered findings.
Each finding must be <=3 sentences and SPECIFIC (cite files, line numbers, alternatives, or evidence as required by your role).

DO NOT critique anything yet. DO NOT propose a synthesized plan. JUST findings from your role's perspective.

When done, reply with your findings to the lead using your final response.
</hyperplan-round-1-task>
```

## Round 2

Collect every contribution with stable finding ids and bundle them by author. Send every member the same bundle through an active handle or a confirmed same-role replacement as described in [Hyperplan](../SKILL.md). Each member challenges only other members' claims.

```
<hyperplan-round-2-task>
Here are the Round 1 findings from the OTHER members of this team (and your own findings, for reference):

[insert Round 1 Findings Bundle]

YOUR TASK (Round 2 - Cross-Attack):
ATTACK the OTHER members' findings ruthlessly from your adversarial role. Do NOT critique your own findings.

Output format - for each of the other members:
- [member-name] Finding #N: [their claim]
  ATTACK: [your specific attack — <=3 sentences. Concrete. Backed by evidence/reasoning per your role.]

Be HOSTILE. Be RELENTLESS. No collegial hedging. If a finding is weak, EVISCERATE it. If you find a finding strong, say "STANDS — [reason]" and move on.

When done, reply with your attacks to the lead using your final response.
</hyperplan-round-2-task>
```

## Round 3

Group challenges by original finding. Send each author only the attacks on their findings. A concession removes a claim. A refinement needs an explicit new justification.

```
<hyperplan-round-3-task>
Your Round 1 findings have been attacked. Here are the attacks targeting YOU:

[member]'s Finding #N: [your original claim]
  - [attacker-name] said: [attack]
  - [attacker-name] said: [attack]
...

YOUR TASK (Round 3 - Defend, Refine, or Concede):
For each of YOUR findings under attack, choose one:
- DEFEND: rebut the attack with concrete evidence/reasoning.
- REFINE: acknowledge the attack landed, restate your finding in a stronger form.
- CONCEDE: acknowledge the attack defeated this finding. State what survives, if anything.

Be HONEST. If you were wrong, concede. If you were right, defend with concrete evidence. If you were partially right, refine. Pride is the enemy here — only defensible positions survive.

Output format per finding: "[finding #N] DEFEND/REFINE/CONCEDE: [explanation <=3 sentences]"

When done, reply to the lead using your final response.
</hyperplan-round-3-task>
```

### Phase 5: Insight distillation (the Lead's job — YOU)

The team is done debating. Your job at this phase is **distillation only** — you do NOT write the work plan. You produce a structured insight bundle that the planner task will consume in Phase 6.

1. **Filter to defensible insights only.** Keep findings that:
   - Were not attacked at all (uncontested), OR
   - Were defended successfully with concrete evidence in Round 3, OR
   - Were refined into stronger form in Round 3.
   Drop everything that was conceded.

2. **Categorize the surviving insights** into 4 buckets:
   - **Hard constraints** — invariants the plan MUST respect.
   - **Decisions made** — choices the debate converged on, with the reasoning trail.
   - **Risks & mitigations** — risks surfaced with their explicit mitigations.
   - **Open questions** — points where the debate did NOT converge; these become user-input gates in the plan.

3. **Build the insight bundle** in this exact shape (this is the payload you hand to the planner in Phase 6):

```markdown
# Hyperplan Insight Bundle: [task title]

## Original User Request
[restate the user's planning request verbatim]

## Hard Constraints (Survived Adversarial Review)
- [constraint] — [which member surfaced it, why it survived attack]

## Decisions (Converged Through Debate)
- [decision] — [reasoning trail: who proposed, who attacked, how it was defended/refined]

## Risks & Mitigations
- [risk] — [mitigation tied to a specific member's finding]

## Open Questions (Unresolved Debate)
- [question] — [the contention] — [why the debate could not resolve it]

## Adversarial Provenance
- skeptic findings that survived: [count]
- validator findings that survived: [count]
- researcher findings that survived: [count]
- architect findings that survived: [count]
- creative findings that survived: [count]
- Total findings filtered out (conceded/destroyed): [count]
```

## Planner handoff

Use a new planning context, separate from the five debate roles. Include the installed ulw-plan skill path and the complete insight bundle. Return the plan or unresolved questions to the lead. Only the lead may handle user approval or write planning artifacts.

```text
[omo:executor:unspecified-high] TASK: Produce an EXECUTABLE work plan from the hyperplan insight bundle below. This is an executable assignment, not a context handoff.
DELIVERABLE: the executable plan, returned as your final response so the lead can present it directly; or, when the bundle's Open Questions block it, the clarifying questions instead.
SCOPE: the insight bundle below is your input. It survived an adversarial cross-critique debate (skeptic, validator, architect, creative and the researcher when available). Every claim here was either uncontested OR defended/refined under attack — conceded findings were already filtered out. You do NOT need to re-explore the codebase or re-derive the constraints — they are already battle-tested. Your value is plan structure, sequencing, dependency analysis, parallelization opportunities, and explicit verification criteria per task.
VERIFY: check the plan against every hard rule below before returning it.
STOP WHEN: the plan satisfies every hard rule below, or you have returned the clarifying questions.

Hard rules for your plan:
- Every Hard Constraint MUST be respected by the plan.
- Every Risk MUST have its Mitigation woven into the relevant task.
- Every Open Question MUST surface as a user-input gate BEFORE the dependent tasks can start.
- Every task MUST have explicit success criteria.

[paste the full Insight Bundle from Phase 5 here]
```
