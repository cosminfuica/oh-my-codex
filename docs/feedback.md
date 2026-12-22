# Everyday plugin feedback

Every project using this installed plugin contributes to one private inbox per Codex profile and marketplace by default. The plugin captures symptoms during ordinary development, even without a workflow run. Capture never starts another agent, contacts GitHub or changes the project. Maintainers investigate separately in the Oh My Codex checkout.

## Capture and controls

Set `{"oh_my_codex":{"feedback":false}}` in your [personal or project settings](operations.md) to disable reporting, runtime detection and the existing run feedback view. A project cannot override a personal opt-out. Disabling capture preserves existing files. Invalid settings suspend capture. The `presets` control also suppresses the automatic instruction. Start a fresh thread after installation.

A worker reports a suspected problem to its lead. A lead with write access calls `omo_feedback` once per symptom and continues the user's request. Alert the user immediately about critical impact, such as possible data loss. Skip ordinary project errors, intentional refusals and expected limits. For example, a reader returning old content after an edit could be reported with

```json
{
  "component": "omo_read",
  "expected": "fresh-data",
  "actual": "incorrect-result",
  "impact": "delay",
  "workaround": "restart",
  "confidence": "high",
  "steps": ["read", "edit", "page"]
}
```

See `npm run --silent omc -- help feedback` for all choices. Use one to eight ordered operations. Arbitrary text, raw commands, file names, repository identifiers, errors and prompts have no field. The tool returns only a local receipt and a stable symptom ID. Use `omo_status` with an owned key and `detail: "feedback"` for the separate [run summary](operations.md#run-status-and-handoffs).

For one turn, say “Do not record plugin feedback.” Requests to avoid storage also suppress reporting through steering and compaction. Use the settings switch for a persistent opt-out.

### Recover a report

If delivery outside the plugin failed or its outcome is unclear, type `/bug retry <id>` or `/feedback retry <id>` with the ID from the local receipt. The lead can preview the original categories and steps in the same project, thread and plugin version, including after compaction. The preview leaves the inbox count unchanged. Check the original destination and any existing receipt before considering another send. Publishing still needs explicit permission. For a pending GitHub issue use [reconciliation](#github) below.

Private thread state keeps the last 16 distinct manual reports, using the latest observation per ID. The preview excludes automatic observations, changes merged from other projects and profile-wide counts. It cannot recover an older version's reports. A receipt with `retryAvailable: false` means the inbox write succeeded but the separate draft could not be saved.

## Automatic observations

The following low-confidence signals help detect friction that the lead worked around. A signal is a reason to investigate. It does not establish a defect.

| Signal         | Trigger                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Repeated error | Three consecutive identical failed local tool calls within a lead turn. A success resets the streak.                           |
| Stale retry    | Three consecutive stale revision failures on the same tool, including partial reader batches.                                  |
| Slow call      | A local plugin tool takes at least five seconds, excluding intentional status waits.                                           |
| Shell fallback | Twice in a turn, a failed read is followed by a matching shell file read observed by the Bash hook.                            |
| Missing result | A confirmed worker stops without a final message or an explicit failure.                                                       |
| No progress    | After a continuation reminder the same progress state reaches the stop guard twice more. Existing reminder limits still apply. |

Signals depend on events the host actually supplies. A missing hook event, busy writer, unavailable inbox or unbound caller can leave gaps. No prompts or shell output are retained for these checks. Temporary digests in private thread state match retry inputs and reader paths within a turn.

`PLUGIN_DATA/feedback/inbox.json` holds up to 512 distinct symptoms. An ID groups the same version, component, expected and actual outcomes and step sequence. Counts measure observations, including possible overlap between runtime and agent reports. A group keeps the latest supported GPT model name (otherwise `other`), first and last times, sources, strongest impact and confidence and latest reported workaround. The tool rejects new groups when full and preserves corrupt or linked files. With all writers stopped, back up the entire private feedback directory before moving it aside to start a fresh inbox. Keep the matching reviews with the archive.

## Independent triage

In this checkout, on the first implementation task of an active day, the lead follows [the repository instructions](../AGENTS.md#everyday-plugin-feedback). There is no timer, daemon or background Codex process. To inspect or run triage at any time, use

```sh
npm run --silent feedback -- list
npm run --silent feedback -- due
```

The commands use the default local marketplace under the active Codex profile. Set `PLUGIN_DATA` to the intended private plugin data directory for a different marketplace. An opt-out here or in personal settings also disables this console.

`due` returns up to five cases and a task for one fresh Explore agent. Prioritize critical cases, medium or high confidence or two or more observations. Single low-confidence reports stay local. Pass only the generated assignment, with no inherited conversation. Use synthetic data, inspect the public entry point and verify the worker's result before recording a verdict. If delegation is unavailable, leave the case for the next eligible session. Do not send project material to another agent.

```sh
npm run --silent feedback -- review <id> <revision> <verdict>
npm run --silent feedback -- draft <id>
```

Replace angle-bracket arguments with the values from the report. The revision prevents a stale review from covering new occurrences.

| Verdict       | Action                                                                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reproduced`  | Draft with `ready-for-agent` after independent reproduction. Preserve the reproduction as a regression test when fixing it.                          |
| `unconfirmed` | Draft with `needs-triage` only after repeated observations. A new occurrence can reopen review on the next UTC day, immediately for critical impact. |
| `unrelated`   | Exclude from the queue and publication. Keep the disposition locally.                                                                                |

## GitHub

Only a maintainer in the trusted checkout should use these commands. The GitHub CLI must already be configured for `github.com`. Review the draft, check for existing issues and follow [the tracker rules](agents/issue-tracker.md). The draft digest binds a decision to exact content. Possessing the digest grants no permission. Require explicit user authorization for the issue or an existing standing authorization covering this repository and report. Never send a sensitive finding publicly.

```sh
npm run --silent feedback -- link <id> <issue-number>
npm run --silent feedback -- publish <id> <approval>
npm run --silent feedback -- reconcile <id>
```

Use `link` to associate an already reviewed case with a verified known issue without posting. Otherwise, after authorization, use `publish` with the current draft's approval value. It verifies the destination `cosminfuica/oh-my-codex`, looks for the exact feedback marker in open and closed issues, and only creates when no match exists. Ambiguous or truncated scans stop delivery. Newly created issues require a matching URL, marker and label on readback. Later observations remain associated locally without extra comments.

A lost reply leaves the case pending. Use `reconcile` to search again without creating, or verify an existing ticket and use `link`. Never replay a pending create. If no issue can be found, investigate the remote outcome before changing the private record. The plugin itself has no GitHub credentials or publishing tool.
