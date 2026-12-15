# Project memory in Codex

Ask **“What does Oh My Codex remember about the sign-in flow? Check the sources.”** For an explicit note, try **“Remember for this project that we rotate the session nonce after sign-in. The check is in test/session.test.js. Share this with Explore.”** Only name a file that exists. Start a fresh chat in the same project and ask about login. No Ultrawork keyword is needed.

This is local project knowledge for the [Oh My Codex plugin](../README.md). Codex's own memory can stay enabled. The stores are independent. If the two disagree, check the current files and the user's latest instructions. Changing the plugin's settings or forgetting a plugin note does not change anything Codex itself remembers.

## Choose a policy

Fresh installs have manual writes, path isolation, automatic lead recall and no worker recall. To enable verified learning and shared worktrees, merge the following object into the personal `$CODEX_HOME/oh-my-codex/settings.jsonc` file. The default home is `~/.codex`. Keep existing agent and category keys.

```json
{
  "memory": {
    "enabled": true,
    "learning": "auto",
    "auto_identity": "git",
    "worker_recall": true,
    "recall": { "enabled": true, "max_items": 3 }
  }
}
```

| Setting                         | Effect                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `learning`                      | `manual` accepts explicit notes. `review` queues every verified lesson. `auto` commits a new verified lesson and queues likely conflicts.                               |
| `auto_identity`                 | `path` uses the real workspace path. `git` also maps validated linked worktrees back to their main checkout.                                                            |
| `worker_recall`                 | Enables delivery of relevant notes that explicitly name the worker or category. Untagged notes stay with the lead.                                                      |
| `recall.max_items`              | Sets a limit from 1 to 5 excerpts, normally 3 for the lead. A named worker receives at most 2.                                                                          |
| `agents.explore.recall.enabled` | Set to `false` under `memory` to block this role. `agents.explore.enabled` also works within `memory`.                                                                  |
| `reflection.enabled`            | Set to `false` to stop learning. Native's `reflection.merge` value `integration` reduces automatic learning to review.                                                  |
| `search.enabled`                | Set to `false` to block explicit searches. Use `recall.enabled` or `oh_my_codex.recall` for automatic retrieval.                                                        |
| `enabled`                       | Set `memory.enabled` to `false` to disable the plugin store, including explicit reads and writes. Disabling the `memory` skill in the plugin settings also disables it. |

The workspace's `.oh-my-codex/settings.jsonc` can restrict personal permissions. A checkout cannot turn on automatic learning, Git sharing or worker disclosure. The plugin checks the main checkout's policy as well when sharing. See [settings precedence](operations.md#optional-settings). After upgrading, review the plugin hooks and start a fresh chat so the host sees the new tool schema.

## How a lesson enters memory

1. A trusted Codex hook sees a lead edit followed in the same turn by a completed, recognized test, build, lint or type check. The plugin checks the edited files again before accepting a lesson. A completed `omo_task` can also supply passing artifact-backed evidence for the final task of a run. A claim of success in chat supplies no proof.
2. With learning enabled, the active lead receives a reflection instruction. It can compare existing topics and distill one reusable project lesson, including a reason, how to check it, useful aliases, optional sources and relevant worker roles. If there is nothing durable, it calls `omo_memory` with only `{"action":"reflect"}`. Only one successful reflection or skip is accepted per turn. With continuation enabled the Stop hook can request one follow-up if the lead missed this step.
3. The plugin checks the current lead, bound turn, opt-outs, evidence and source fingerprints. The model decides what the evidence means. A passed check alone cannot establish that every sentence of a lesson is correct. The plugin does not mine chat history or run a second inference service. A denied MCP call, unsupported host event or skipped reflection yields no new verified note.
4. An exact duplicate produces no new commit. Changed content under a known key, an explicit `conflictsWith` target or an automatic lesson with strong topic overlap goes to review. Similarity is a heuristic. Reuse stable keys for decisions and explicitly identify contradictions that use different vocabulary.

For private turns say **“Do not use memory for this request.”** This English phrase suppresses plugin retrieval and live memory-tool access for that turn. It cannot retract context already supplied, including startup pins. For confidential projects disable the store in settings before opening the chat. Keep credentials, personal information, commands, transcripts and raw output out of notes and tags. Pattern checks catch common mistakes and cannot detect every sensitive value.

## What reaches a model

The lead receives a bounded JSON excerpt marked as untrusted project data. Local BM25 ranking weighs the key, tags and body, with identifier splitting, common developer aliases, accent normalization and CJK bigrams. Tags handle project-specific vocabulary. For a question without shared terms the lead can inspect the topic catalog and choose which documents to read. This is local text ranking with model-assisted selection. There is no embedding service.

Use `pinned: true` sparingly for an explicit agreement intended to appear at startup. After compaction the hook reopens current revisions, including the matching passage of a long note. Private thread state keeps references and evidence fingerprints instead of duplicate note bodies. Marking a source stale or forgetting the note removes it from future automatic retrieval. Use `read` to inspect it if still committed.

A note can grant `workers: ["explore", "category:deep"]` or `["*"]`. Only a successfully identified named OMO launch can receive an excerpt through `SubagentStart`. The plugin rechecks scope and revision at delivery. The worker's original assignment, model settings and receipt stay independent. The one-shot Plan Reviewer is excluded. Worker MCP bindings cannot open or change the store. A lead that quotes material in an assignment or shares a conversation can still disclose it, so keep private notes out of worker requests.

## Inspect and correct notes

Ask for these actions in chat or use the `omo_memory` tool in the active project.

| Action                   | Use                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                 | Inspect the effective policy, repository, committed and pending counts, and any old notes in this exact worktree.                                         |
| `list`, `search`, `read` | Browse keys and tags, rank up to 10 matches by `query`, or inspect a full note and its freshness by `key`.                                                |
| `remember`               | Save an explicit fact, decision, lesson or agreement. New notes default to lead-only. Use `tags`, `workers`, `sources`, `pinned` and `ttlDays` as needed. |
| `reflect`                | Submit a verified lesson or skip. This requires a live Codex lead with current evidence.                                                                  |
| `review`                 | Compare pending text with the stored version. A pending candidate is excluded from automatic recall and search.                                           |
| `accept`, `reject`       | Apply only the decision named in a direct user message. The proposal must still refer to the current revision.                                            |
| `audit`                  | Show stale notes and potentially related pairs. Consolidation is reviewed by the user. No automatic deletion.                                             |
| `history`, `forget`      | Inspect the last 25 local commits or remove one current key. Forgetting keeps older revisions.                                                            |

If a correction is proposed, read the comparison and send **`approve memory <id>`** or **`reject memory <id>`** as its own message, using the 16-character review ID. A quote inside a longer request cannot authorize it. If the base changed, inspect the latest note before proposing another correction. An approved automatic correction preserves an agreement, its pin and the existing worker scope.

## Storage and recovery

The host supplies `PLUGIN_DATA`. The private bare Git repository is `PLUGIN_DATA/memory/<project-hash>.git`. Each commit holds Markdown blobs. New notes have versioned metadata. Plain notes from 0.4.0 remain readable without a rewrite. A private sibling `<project-hash>.reviews.json` contains pending candidates and bounded suppression hashes for rejected or forgotten content. Proposals expire after 30 days and are pruned on the next store write. Up to 32 can be pending. Git history and previous model context may retain old content. Forgetting a note does not erase its history.

The initial project hash is SHA-256 of the canonical workspace path. Standard linked worktrees can use the corresponding directory in the main checkout after the plugin verifies the `.git` file, admin directory under `.git/worktrees`, `commondir` and reverse `gitdir` link. A second clone in another directory is separate even with the same remote. Ambiguous layouts keep a local identity. The shared store does not combine workflows or edit either checkout. Use `workspaceOnly: true` to inspect earlier worktree-local notes. Migration is explicit.

On the first note write in Git mode the plugin records a private `.identity` fingerprint of the Git directory's device, file ID and creation time. A replacement clone with a different fingerprint gets a separate repository even if it reuses that path. Restoring a checkout from backup can also change its fingerprint. Legacy notes without such a binding and non-Git projects depend on the directory path. Avoid reusing those folders for unrelated work. Keep the identity file with the repository and review queue when backing them up.

Each of up to 256 committed notes can include 12 tags and 4 regular relative source files up to 1 MiB each. Source checks use SHA-256 of current files in the requesting checkout. Missing, changed or linked sources and expired notes stay out of automatic recall. Reverify a changed file before refreshing the note. For volatile information choose `ttlDays` from 1 to 3650. Expiry leaves a readable revision. Use `audit` to find stale notes.

When Git, a source or private state is unavailable, the plugin skips unsafe automatic context. Check `status` and `audit` before relying on it. If storage is damaged, stop writes and back up the bare repository and queue together. Check the repository with `git --git-dir=<repository> fsck`. The plugin never stages memory in a project or synchronizes it remotely.

## Native scope and verification

This port adapts [OMO Native's memory core](https://github.com/code-yeongyu/oh-my-openagent/tree/2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4/packages/memory-core) and [reflection and recall concepts](https://github.com/code-yeongyu/oh-my-openagent/tree/2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4/packages/omo-senpi/src/components/memory) to Codex hooks and the active model. It omits Native's separate background agents, transcript journals, scheduled consolidation, personal profiles and cross-device sync.

Run `node --test test/memory-*.test.mjs` for the local contracts. `npm run test:codex` installs the plugin in a disposable Codex home, runs actual host events and verifies the request bodies through a loopback model fixture. The fixture checks transport and evidence handling. It does not evaluate a generative model's judgment.
