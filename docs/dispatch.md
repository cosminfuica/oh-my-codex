# Configure and verify Codex workers

Choose the lead in Codex. The plugin can select a different listed Codex model, thinking level and prompt for each fresh child when the host and the user permit delegation. An ordinary Codex agent without an OMO selector keeps its ordinary behavior.

## Choose a profile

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

## Check the desktop handoff

After an upgrade, review the changed hooks and open a **fresh thread**. An existing chat can keep the earlier tool catalog and hook paths even when the new files are installed and trusted. Verify that `omo_status` accepts `{"detail":"workers"}`. An empty list is normal before the first launch. A schema error is a reason to check the loaded version.

Ask Codex to use a fresh Explore worker to locate a symbol and a fresh Gate Reviewer to verify the result. Ask both for their public OMO receipt. Use the [agent dispatch instructions](../plugins/oh-my-codex/skills/ultrawork/references/agents.md) for precise tool arguments.

1. Get `spawn` from `omo_task` action `claim` or `omo_role` with a role, unique `task_name` suffix and `task`. A preview creates no worker. Use only a permitted host launch. The visible name carries the role and category, so keep secrets out of the suffix. Do not rely on a role prefix inside a desktop message.
2. On named hosts use the whole returned `spawn` with `fork_turns: "none"`. The pre-tool hook can fill in omitted preferences. The child-start hook loads the selected core, role, category and assigned skills. Protected messages are left intact. The hook reads only the first session metadata record at the child path Codex provides to match its parent, public name and id. No assignment, conversation or prompt body is saved in the dispatch record.
3. Match `omo_status` with `{"detail":"workers"}` against the actual host handle. `requestedModel` and `requestedEffort` describe launch arguments. `model` comes from the child-start event. `confirmed` requires both a matching launch result and a generated prompt receipt. Compare `delivery` with the public receipt returned by the child. Use the app's own child settings to verify effort separately. A receipt alone cannot establish that the model followed its instructions.
4. A graph tracks claims separately from worker assignments. Use `assign` with the actual handle after verification. An interrupted or cancelled claim cannot authorize a fresh worker. After pausing, check any old handles and retry unfinished assignments to obtain new names. A revoked receipt cannot authorize another checkpoint. Stop active handles with the host's interrupt tool and check the host's agent list. The plugin cannot terminate an agent itself. When identity is unavailable, launch one at a time. If an interruption left an unidentified launch outstanding, use a fresh thread or a host that provides explicit child identities. Never count unconfirmed delivery as a review.

The [plan review protocol](../plugins/oh-my-codex/skills/ulw-plan/references/review.md) requires user-requested planning, a draft observed in that session and one new launch per revision and round. Start the planning request directly in the thread that will perform the review. Some desktop thread-management calls arrive as tool output and do not trigger `UserPromptSubmit`. A relay or an existing file cannot establish planning intent. Use the neutral `spawn` from `omo_plan` action `launch`. When recording the receipt, supply the complete named handle (`/root/…`) returned by Codex. The child UUID belongs to a different namespace. For a protected message the worker checks the exact task against the neutral target and acknowledges it in the final reply. This depends on the worker's compliance. The lead cannot turn a missing acknowledgment or rejection into approval. The older readable marker path replaces caller framing before launch. Both paths require an observed, unambiguous verdict from the correct worker. If that event is missing, record an inconclusive review.

For an independent checkpoint, ask the verifier to put `APPROVE` or `REJECT` on the first line of its final answer and give its evidence below. On named launches, `confirmed` records prompt delivery and `approved` records the observed decision. Read the report before completing the task. If the decision is missing or negative, resolve the issue and request a fresh review.

## Limits

Hooks guard supported structured edits and the plugin's own workflow tools. They cannot sandbox arbitrary shell commands. Use Codex permissions. A full-context fork inherits the parent's settings. Tool access, background scheduling, private reasoning and generated text remain under the host's control. The local `npm run test:codex` suite checks outgoing model requests against synthetic replies. A signed-in app check additionally measures what live workers acknowledge. Neither predicts the quality of every future result.
