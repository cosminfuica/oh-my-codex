# Feature controls

The [captured host flags](../test/fixtures/native-registry.json) describe a different client. This table preserves their order and identifies the closest local control. These names are a lookup guide. They do not import a profile or create aliases for another host.

Use `omo_status` detail `controls` to see effective values. To opt out, set a feature to `false` under `oh_my_codex`. For `memory` use `memory.enabled`, for `githubReminder` use `github_cli_reminder.enabled` and for `skill NAME` add the name to `disabled_skills`. See [settings](operations.md#optional-settings). Codex rows require client controls. Absent means there is no corresponding capability to disable.

| Source flag                                   | Local control             | Scope                                                                                                    |
| --------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `omo-senpi-disabled`                          | `Codex`                   | Disable this plugin in the client. A running process may persist until the next thread.                  |
| `omo-senpi-config-startup-disabled`           | `presets`                 | Suppress model-specific startup instructions. Safety and privacy settings are always read.               |
| `omo-senpi-model-profile-disabled`            | `profiles`                | Disable lead profiles and weighted worker routing. Explicit worker pins still apply.                     |
| `omo-senpi-bundled-skills-disabled`           | `skills`                  | Disable bundled skill expansion in this plugin. The host owns discovery.                                 |
| `omo-senpi-skill-commands-disabled`           | `commands`                | Suppress forwarded command guidance. Whole-workflow keyword recognition has its own control.             |
| `omo-senpi-native-badge-disabled`             | `progress`                | Suppress the automatic progress line. Manual inspection remains available.                               |
| `omo-senpi-onboarding-disabled`               | `skill onboarding`        | Disable the project walkthrough.                                                                         |
| `omo-senpi-init-deep-advisor-disabled`        | `advisor`                 | Disable startup suggestions about repository guidance.                                                   |
| `omo-senpi-onboarding-scan-disabled`          | `memory`                  | Disable the note store including source preview. Discovery and import always require a separate request. |
| `omo-senpi-side-panel-disabled`               | `progress`                | Disable automatic progress feedback. Offline snapshots are generated only on request.                    |
| `omo-senpi-telemetry-disabled`                | `activity`                | Leave per-thread usage counters off. Personal opt-in is required and project opt-out wins.               |
| `omo-senpi-ultrawork-disabled`                | `keywords`                | Suppress automatic workflow selection.                                                                   |
| `omo-senpi-skill-pointers-disabled`           | `commands`                | Suppress skill links in command guidance. Also disable keywords for mode pointers.                       |
| `omo-senpi-ulw-execute-continuation-disabled` | `continuation`            | Suppress Stop reminders. Explicit proof requirements remain in effect.                                   |
| `omo-senpi-ulw-loop-disabled`                 | `skill ulw-loop`          | Disable new loop operations while preserving inspection and cancellation.                                |
| `omo-senpi-evidence-retention-disabled`       | `retention`               | Disable evidence cleanup requests. No automatic sweep runs.                                              |
| `omo-senpi-js-kernel-guard-disabled`          | `Codex`                   | Codex governs its tools and approvals. No separate JavaScript kernel is registered.                      |
| `omo-senpi-todo-fanout-reminder-disabled`     | `reminders`               | Disable the observed plan update hint.                                                                   |
| `omo-senpi-question-gates-disabled`           | `decisions`               | Disable new workflow decision requests. Pending decisions cannot be bypassed.                            |
| `omo-senpi-claim-receipt-disabled`            | `checks`                  | Suppress optional check and edit feedback. Required verification still applies.                          |
| `omo-senpi-git-master-attribution-disabled`   | `attribution`             | Disable the requested trailer helper. No automatic co-author is added.                                   |
| `omo-senpi-github-cli-reminder-disabled`      | `githubReminder`          | Disable the GitHub CLI reminder.                                                                         |
| `omo-senpi-fallback-architect-disabled`       | `fallback`                | Disable the technical launch failure suggestion. No automated retry runs.                                |
| `omo-senpi-ast-grep-disabled`                 | `ast`                     | Disable the AST integration.                                                                             |
| `omo-senpi-builtin-mcps-disabled`             | `remote`                  | Disable remote queries. The personal server settings can disable either catalog separately.              |
| `omo-senpi-lsp-disabled`                      | `lsp`                     | Disable language tools. The diagnostics preference separately controls diagnostic requests.              |
| `omo-senpi-x-search-disabled`                 | `skill x-search`          | Disable the packaged public post workflow.                                                               |
| `omo-senpi-computer-use-disabled`             | `skill browser`           | Suppress the browser workflow and computer command suggestion. Native tools remain under host control.   |
| `omo-senpi-feedback-disabled`                 | `feedback`                | Disable local incident guidance, capture, triage and redacted feedback reports.                          |
| `omo-senpi-device-service-disabled`           | `Codex`                   | Pairing and device access are not provided by the plugin.                                                |
| `omo-senpi-remote-disabled`                   | `skill omo-relay`         | Disable the packaged remote handoff workflow.                                                            |
| `omo-senpi-browser-bridge-disabled`           | `skill ultimate-browsing` | Disable assisted browsing and the offline export inspector. Use the browser skill control separately.    |
| `omo-senpi-desktop-toolkit-disabled`          | `Codex`                   | Control app access in the client. There is no plugin desktop service.                                    |
| `omo-senpi-claude-code-disabled`              | `Absent`                  | No secondary agent runtime or provider.                                                                  |
| `omo-senpi-comment-checker-disabled`          | `comments`                | Disable the external checker. Use checks for built-in feedback.                                          |
| `omo-senpi-task-disabled`                     | `tasks`                   | Disable new dispatch and task advancement. Safe cleanup remains available.                               |
| `omo-senpi-thread-disabled`                   | `handoff`                 | Disable local handoff reports and remote command guidance. The client owns its chat controls.            |
| `omo-senpi-memory-disabled`                   | `memory`                  | Disable local notes and related learning. The client has its own memory settings.                        |
| `omo-senpi-config-watch-disabled`             | `progress`                | Suppress change notices. Settings remain live so permission changes are honored.                         |
