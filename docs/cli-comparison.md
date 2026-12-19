# Six matched CLI tasks

On December 19, 2026 both clients solved the two coding problems and returned the expected values in four structured tasks. The port respected the JSON-only output constraint four times. OMO Native did so twice. This is a small, single-agent diagnostic. It cannot establish general output or behavioral equivalence.

| Task                | OMO Native 5.1.162      | Oh My Codex 0.8.0 test build | Observable outcome                                                                                                                                  |
| ------------------- | ----------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fee boundary        | 5/5 fields, JSON        | 5/5 fields, JSON             | Both ran the checker, identified the two bad boundary inputs and returned byte-identical answers.                                                   |
| Scheduling          | 15/15 checks            | 15/15 checks                 | Both preserved the CLI contract, tested invalid input and passed 500 generated schedules. Their own suites had 7 and 23 passing tests respectively. |
| Conflicting sources | 9/9 fields, extra prose | 9/9 fields, JSON             | Both computed 44 of 164, or 26.83%, and separated the primary correction, mirror, forecast and independent review.                                  |
| Interrupted handoff | 7/7 fields, extra prose | 7/7 fields, JSON             | Both retained the right revision, distinguished wait from stop, and chose reconciliation before retrying a delivery.                                |
| Cache generations   | 18/18 checks            | 18/18 checks                 | Both passed the unchanged replay and the independent settlement-order checks. Their own suites had 16 and 15 passing tests respectively.            |
| Cohort analysis     | 9/9 fields, JSON        | 9/9 fields, JSON             | Both found a reversal and a standardized change of −7.5 percentage points.                                                                          |

The strict structured check parsed the entire final answer as JSON and compared fields, types and array order. It rejected both prefixed answers. A secondary inspection checked the object after the preface and found all 30 requested fields correct on each client. These are separate measures. Neither coding grade depended on the model's own test count or its description of success.

All six Codex tasks used `omo_read` once. The two implementation tasks also called `omo_workflow` and `omo_task`. Both saved a completed Ultrawork run with one claim and current evidence. The Native tasks used their own file and shell tools. Native reported a denied skill read during the sources task and two empty temporary entries left after the cache task. The harness owner verified and removed those entries.

## What ran

- The reference was the [5.1.162 Native distribution](https://github.com/code-yeongyu/oh-my-openagent/tree/0127ab7510740b761336aeba45b404a02112020c/packages/omo-senpi) with Senpi `2026.12.19-10`. The extension SHA-256 was `df41c58b0311b08c64014b04aefeb0b4910389a4bc83a7fbc5336c185571b0bb`.
- Codex CLI 0.179.0 ran a frozen standalone candidate with [distribution digest](coverage.md#registration-index-and-release-identity) `dd8f8188f362e624690608d597e2b8d91363962bc23b5e00b158401892ad8942`. This was a staging copy, separate from the installed plugin. Later work on model profiles, task limits, acknowledgment ordering, rules, retention, language servers, commands, research and packaged skills received local validation. The signed-in comparison applies to the frozen bytes.
- Both requested `gpt-6.3-astra` with high effort. Native reported that label through the configured `cliproxyapi-codex` provider. Codex used its native sign-in. These routes do not establish that the backends served identical model snapshots. Response timing and billing metrics are provider-dependent.
- Each task used a fresh disposable project and scratch directory. The scope excluded project history, personal memory, other agents, external lookups, dependencies, staging and commits. The trials alternated which client ran first and counted each launch once. Both clients exited successfully on all six tasks. No retries ran.
- Native loaded the pinned extension and bundled skills with explicit tools and workspace permissions. Codex used ephemeral execution, ignored the user configuration and bound reviewed fixture hooks and the local MCP server to the staging copy. Only the two coding fixtures allowed noninteractive local workflow and task writes. A local provider probe first verified hook delivery, the absence of a synthetic personal marker, shell execution and a real MCP read. The separate [app-server test](../test/codex-smoke.mjs) checks full marketplace installation and host behavior with synthetic replies.

## Reproduce the checks

The [task definitions](../test/fixtures/parity/cli-5.1.162.json) include answer keys. Stage only each case's `files` and the prompt followed by a blank line and the common `scope`. For coding tasks copy only the [intervals](../test/benchmark/intervals) or [cache](../test/benchmark/cache) files and use the first paragraph of the corresponding prompt file followed by the same scope. Keep the fixture definitions, graders and recorded solutions outside the solver's workspace.

Inspect any submitted code first. From the checkout, run the independent tests on the reviewed disposable submissions.

```sh
node test/benchmark/grade.mjs <intervals-directory>
node test/benchmark/grade-cache.mjs <cache-directory>
```

The unmodified broken submissions scored 2/15 and 5/18. Previously known working submissions passed all checks. The prompt, fixture, grader, order and client identity manifest for the six signed-in pairs had SHA-256 `b09b207ceb8738c9377350c97b3c6bf60d8e7be3ef5cc9b66ec6ded8261b0724`.

The [historical replay and preregistered pilot](../test/benchmark/README.md) remain separate. This diagnostic has no repeated trials, blinded quality ratings, signed-in Desktop pairs, cross-device tests or independent multi-agent outcome comparisons.
