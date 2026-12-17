# Configure and verify Codex workers

Choose the lead in Codex. The plugin can select a different listed Codex model, thinking level and prompt for each fresh child when the host and the user permit delegation. An ordinary Codex agent without an OMO selector keeps its ordinary behavior.

## Choose a profile

The owning Lead can inspect settings with `omo_status` detail `controls` and [preview a project routing change](operations.md#change-project-routing). A weighted preference only selects from the models and effort grades available to Codex. The running Lead keeps its model. When an unambiguous technical failure prompts an architecture check, verify the original worker’s state before delegating again. A refusal, cancellation or user denial stops the affected action.

Merge the keys you want into `$CODEX_HOME/oh-my-codex/settings.jsonc` (normally `~/.codex/oh-my-codex/settings.jsonc`) or `.oh-my-codex/settings.jsonc` in the active thread's project. These choices are examples. Use `npm run omc -- doctor` from this checkout to see the local `workerModels` catalog. Check the actual host's list if it differs.

```json
{
  "agents": {
    "explore": {
      "models": [
        { "model": "gpt-6-luna", "reasoning": "low" },
        { "model": "gpt-6.2-sol", "reasoning": "medium" }
      ]
    },
    "librarian": { "model": "gpt-6.2-sol", "reasoning": "medium" },
    "gate-reviewer": { "model": "gpt-6.3-astra", "reasoning": "xhigh" }
  },
  "categories": {
    "quick": { "model": "gpt-6-luna", "reasoning": "low" },
    "deep": { "model": "gpt-6.2-sol", "reasoning": "high" },
    "ultrabrain": { "model": "gpt-6.3-astra", "reasoning": "max" }
  }
}
```

- A single `model` or an ordered `models` list selects the first available entry. Only the bare GPT id is sent to Codex. The plugin checks listed ids in `models_cache.json` and the current lead model. No credentials, endpoints, model calls or background catalog refreshes are involved. A missing catalog keeps the lead unless the caller supplies an explicit override. A cache can be stale. Review warnings and verify actual launches. Runtime provider failures need a fresh, authorized dispatch.
- With no configured model, the default is to inherit the lead. Optional `"oh_my_codex": { "model_routing": true }` prefers a listed Luna for Explore, Librarian and Quick, Sol for unspecified-low, Writing and Git, and Astra otherwise. Explicit per-role and category entries work without that switch. It leaves the lead unchanged.
- Choose the role and category before claiming work. A named role prefers its own model list, then its category. Its effort uses a matching model entry, agent setting, built-in named effort, category setting, then the category default. An executor prefers the category settings to a common `agents.executor` value for each field. In a higher configuration layer a direct grade can override a lower layer's per-model grades while retaining the model order.
- When copying a Native profile, `variant` can set the effort on an agent, category or individual model entry. An explicit `reasoning` or `reasoning_effort` on the same entry takes precedence. Check the resolved model and effort with `omo_role` before dispatch.
- A graph node or direct `omo_role` request can specify `model` and `reasoning_effort`. A Markdown plan can specify `Model: gpt-6.2-sol` and `Reasoning effort: high` on separate indented lines. These override the defaults. Preserve the resulting settings when launching that attempt. Never override a user restriction.
- Codex levels include `low`, `medium`, `high`, `xhigh`, `max`, `ultra` and `persistent` where the selected model supports them. Unsupported settings produce warnings. A configured level between available levels uses the lower one, bounded by the listed minimum and maximum. Without a known list the plugin uses conservative family limits. Invalid explicit levels fail. Older UUID workers can require inherited effort.
- An explicit category wins. Without one, a named role has its own default. Unlabeled executor tasks use the title and write paths. Proofs of invariants or complexity suggest `ultrabrain`, root-cause or concurrency investigations suggest `deep`, writes across top-level paths suggest `unspecified-high`, and mechanical spelling changes suggest `quick`. Other requests use `unspecified-low`. This is a fallback. Specify a category for a better-informed choice, including non-English task descriptions.

Only the personal file may define extra roles. For example, `"agents": { "schema-reader": { "extends": "explore", "prompt_append": "Report each affected schema and consumer.", "reasoning": "medium" } }` creates a read-only specialist. Use lowercase letters and single hyphens, at most 32 characters. Extend `explore`, `librarian` or `executor`. The base role sets the scope. A custom role cannot issue reviewer credentials. Set `prompt` to replace its persona, `prompt_append` to add to it or `disable` to switch it off.

## Restrict OMO workers to specific models

Set a hard limit in your personal settings when falling back to another model would be unacceptable.

```json
{
  "oh_my_codex": { "allowed_models": ["gpt-6-luna", "gpt-6.2-sol"] }
}
```

Use a nonempty array of bare Codex GPT IDs. The root, `[native]` and `[codex]` sections and the project file can each narrow this list. An invalid or unreadable settings layer, empty intersection or unavailable pin stops OMO dispatch. Leave the key absent to keep the usual preference behavior.

Restricted launches require a listed model with known reasoning levels in the profile's local `models_cache.json`. The plugin accepts a host `fetched_at` timestamp up to five minutes old and rejects future dates and duplicate model records. It never refreshes that cache. If unavailable, check the model list in Codex before retrying. Among eligible models, the resolver tries the usual preferences, the lead, then the remaining allowed IDs in order. An explicit effort skips incompatible models. An explicit model stays pinned.

Use a fresh named OMO worker. The plugin sends the selected model even when it matches the lead and checks the named child identity, reported model and current restrictions before issuing a receipt. It refuses restricted marker and full-context launches. This setting covers OMO dispatch through trusted hooks. Ordinary Codex launches and the host's internal provider selection remain under Codex control. A startup warning cannot cancel an already launched process. Interrupt any failed or unconfirmed child in the host before retrying.

## Check the desktop handoff

After an upgrade, review the changed hooks and open a **fresh thread**. An existing chat can keep the earlier tool catalog and hook paths even when the new files are installed and trusted. Verify that `omo_status` accepts `{"detail":"workers"}`. An empty list is normal before the first launch. A schema error is a reason to check the loaded version.

Ask Codex to use a fresh Explore worker to locate a symbol and a fresh Gate Reviewer to verify the result. Ask both for their public OMO receipt. Use the [agent dispatch instructions](../plugins/oh-my-codex/skills/ultrawork/references/agents.md) for precise tool arguments.

1. Get `spawn` from `omo_task` action `claim` or `omo_role` with a role, unique `task_name` suffix and `task`. A preview creates no worker. Use only a permitted host launch. The visible name carries the role and category, so keep secrets out of the suffix. Do not rely on a role prefix inside a desktop message.
2. On named hosts use the whole returned `spawn` with `fork_turns: "none"`. The pre-tool hook can fill in omitted preferences. The child-start hook loads the selected core, role, category and assigned skills. Protected messages are left intact. The hook reads only the first session metadata record at the child path Codex provides to match its parent, public name and id. No assignment, conversation or prompt body is saved in the dispatch record.
3. Match `omo_status` with `{"detail":"workers"}` against the actual host handle. Under `routing`, `requested` records the first preference or explicit pin and `selected` records the resolved model and effort. Previews and claims end here. For named launches, `sent` records the arguments seen by the post-tool hook (a null model indicates inheritance). `observed` comes from the identified child-start event. Its effort is null because this event supplies no independent effort evidence. Check the actual outgoing request or the app's own child settings separately. The older `requestedModel` and `requestedEffort` fields retain the intended launch values. `confirmed` requires a matching launch result and a generated prompt receipt. Match `delivery` to the fresh public receipt returned by that child for this attempt.
4. A graph tracks claims separately from worker assignments. Use `assign` with the actual handle after verification. A revoked receipt cannot authorize another checkpoint. After pausing, inspect all outstanding handles. Stop obsolete workers with the host's interrupt tool and require a matching terminal observation before releasing their scope. The plugin cannot terminate an agent. If the host omits the child header, launch one at a time. A conflicting identity or missing terminal observation leaves the scope occupied, even after changing threads.

In a 0.6.0 test, killing the startup hook left a run marked `confirmed` even though the hook returned no receipt. A local record alone cannot prove the host delivered the instructions. If the receipt is missing or conflicts with the handle, hold dependent work, check the worker in Codex and inspect partial changes before considering reassignment.

The [plan review protocol](../plugins/oh-my-codex/skills/ulw-plan/references/review.md) requires user-requested planning, a draft observed in that session and one new launch per revision and round. Start the planning request directly in the thread that will perform the review. Some desktop thread-management calls arrive as tool output and do not trigger `UserPromptSubmit`. A relay or an existing file cannot establish planning intent. Use the neutral `spawn` from `omo_plan` action `launch`. When recording the receipt, supply the complete named handle (`/root/…`) returned by Codex. The child UUID belongs to a different namespace. For a protected message the worker checks the exact task against the neutral target and acknowledges it in the final reply. This depends on the worker's compliance. The lead cannot turn a missing acknowledgment or rejection into approval. The older readable marker path replaces caller framing before launch. Both paths require an observed, unambiguous verdict from the correct worker. If that event is missing, record an inconclusive review.

For an independent checkpoint, finish the work and record the evidence before requesting review. Use the current task's `running[].reviewPrefix` plus a unique suffix for the verifier's task name. Ask the verifier to put `APPROVE` or `REJECT` on the first line of its final answer and give its evidence below. On named launches, `confirmed` records local launch confirmation and `approved` records the observed decision. Read the report before completing the task. Approval is single use for this attempt. If missing, negative, ambiguous or stale, resolve the issue and obtain a fresh review.

The claim's `routing.alternatives` lists remaining model IDs compatible with the original request. A pin has no alternatives. Preserve this list from the claim before passing its explicit spawn arguments. A later attempt still requires current authorization, a fresh availability check and the original effort constraints. These hints grant no permission to retry.

## Send an advisory update and verify receipt

See [team monitoring and cancellation](operations.md#monitor-a-team) for waiting on a prerequisite, auditing prior attempts and retiring a pool. `omo_status` detail `team` reports one member per claimed attempt, including superseded attempts. Compare the handle, launch status, confirmed delivery and terminal observation separately.

For a graph with `pool: true`, use an assigned, confirmed, running worker outside the verification roles. Never message a one-shot reviewer. If receipt matters, tell the task owner in the original assignment to stay active for the expected update and acknowledge it in the final report. Set a deadline and report a missing update as a blocker. The Lead must enforce this sequence. The scheduler does not automatically make a message a prerequisite.

1. Keep the owning Lead active until acknowledgment. Call `omo_task` with `action: "update"`, the current `key`, `id`, `attempt`, exact `worker` handle and public `message`. The default lifetime is 300 seconds. Use the host's permitted `send_message` once with the returned `send` object unchanged. It asks for an exact `OMO ACK <token>` line in the worker's final report.
2. Wait for the worker result. Page `omo_status` with the key and `detail: "updates"` using `nextCursor` as `cursor`. Match the target, attempt and token. Require `status: "acknowledged"` and `delivered: true`. A queue response, empty completion, launch receipt or mailbox notification cannot establish receipt. If the ACK is missing, expired or unobservable, hold dependent work and report the gap. After interruption, recheck status before acting.
3. Check that the worker actually applied the correction. Verify the files and criteria. Record the producer's result with `omo_task` action `complete`, keeping the outcome, `decision`, `unresolved` caveats and artifact names safe for downstream readers. Acknowledge receipt and assess correctness separately.
4. Before dispatching downstream review, read the required result with `omo_status` using `detail: "result"`, `key`, `id`, `attempt` and the result `sha256` from the pool. Check all artifact pages. Require the dependent worker to retrieve every direct dependency before reviewing. It can list them with only the key and `detail: "result"`, then fetch each by id, attempt and digest. Follow `nextCursor` on both lists. A brief previews at most four predecessors and can shorten decisions. Hold on missing, stale or inaccessible evidence or an unresolved prerequisite.

For a structured technical failure, follow [attempt recovery](../plugins/oh-my-codex/skills/ultrawork/references/agents.md#recover-a-dispatched-attempt). Inspect partial changes and external effects, then supply `attempt`, `inspection` and `reason` with an authorized `retry` on the keyed task. Use the new claim's route. Never retry a denial, refusal, interruption or model restriction.

## Limits

Hooks guard supported structured edits and the plugin's own workflow tools. They cannot sandbox arbitrary shell commands. Use Codex permissions. A full-context fork inherits the parent's settings. Tool access, background scheduling, private reasoning and generated text remain under the host's control. The local `npm run test:codex` suite checks outgoing model requests against synthetic replies. A signed-in app check additionally measures what live workers acknowledge. Neither predicts the quality of every future result.
