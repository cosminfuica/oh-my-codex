# Project memory in Codex

Ask **“What does Oh My Codex remember about the sign-in flow? Check the sources.”** For an explicit note, try **“Remember for this project that we rotate the session nonce after sign-in. The check is in test/session.test.js. Share this with Explore.”** Only name a file that exists. Start a fresh chat in the same project and ask about login. No Ultrawork keyword is needed.

This is local project knowledge for the [Oh My Codex plugin](../README.md). Codex's own memory can stay enabled. The stores are independent. If the two disagree, check the current files and the user's latest instructions. Changing the plugin's settings or forgetting a plugin note does not change anything Codex itself remembers.

## Check readiness and preview a project fact

Ask the active Lead to call `omo_memory` with `{"action":"readiness"}`. From the checkout you can also run `npm run omc -- memory '{"action":"readiness"}'`. This checks effective permissions, the plugin data directory and an external Git version without opening notes, scanning files or writing anything. A missing `PLUGIN_DATA` outside Codex prevents storage. `ready` covers these prerequisites only. It cannot prove write access, trusted hooks, the integrity of existing notes or that a user has approved an import. Check `activeLead` separately. You can stop here.

1. To select a source, send **`preview memory docs/testing.md`** by itself. Choose one existing, public, unlinked UTF-8 project file up to 1 MiB. The Lead reads that file as untrusted evidence and distills one fact of at most 900 characters, for example `{"action":"preview","key":"checks","text":"Run the smoke suite before packaging.","sources":["docs/testing.md"],"tags":["release"]}`. The user and Lead must check that the source supports the fact. A file hash alone cannot do that.
2. Review the current and proposed versions, source SHA-256, conflict keys, tags, lifetime, pin and worker audience. Check related notes with `read` if their keys differ. The preview leaves the store and workspace unchanged. Stop now to cancel. The host can retain the conversation and the plugin's thread state records a fingerprint of your selection.
3. Only to keep a pending copy, send **`propose memory <preview id>`** as your next message in the same thread. The Lead calls `propose` with the preview ID and identical fields. This saves a private pending proposal, excluded from recall. It grants no permission to commit.
4. Inspect the proposal and send **`approve memory <pending id>`** or **`reject memory <pending id>`** by itself. The Lead applies that decision with `accept` or `reject`. The plugin checks the current project, recipients, sources and committed tree. Even a change to another key can invalidate a preview. Reject stale proposals and preview again. A quote, tool response or old ID cannot replace a user decision.

For several possible facts from the same selected source, the Lead can call `understand` before step 2. Supply `sources` with that one file and `candidates` with one to four distinct keys. Each candidate has `key`, `text`, a one-based `line` and an exact `quote` of 16–240 characters, optionally `kind` and `tags`. The plugin checks the line, numeric values and source revision. Codex and the user still need to check the meaning. The response gives an independent preview ID per fact. Only propose the selected fact with its original fields and `sources`, leaving out `line` and `quote`. A changed source invalidates that preview. Repeat selection for a different fact.

History is optional. Only the Lead should use the [session reader](../plugins/oh-my-codex/skills/coding-agent-sessions/SKILL.md) for an explicitly authorized same-project lookup. Prefer a single known export. The reader's `digest` command requires an exact relative path and reports a limited first request and latest answer, skipped rows and truncation. A new request clears the prior answer. Omitted or missing text cannot establish completion. See [scope and redaction limits](operations.md#permissions-and-privacy). A lookup grants no import permission. For a durable fact, separately select an existing public project file that supports it. Never turn a transcript into a source file. Raw session import, background mining, scheduled cleanup and cross-device sync are unavailable.

## Save or resume a walkthrough

A readiness check saves nothing. To opt in, send **`onboarding start`** by itself in a writable Lead turn. The Lead calls `{"action":"onboard","step":"start"}`. Ask for progress with `{"action":"onboarding"}` at any time. It returns the stage, guidance and available choices without opening notes. The CLI can also check progress with `npm run omc -- memory '{"action":"onboarding"}'` using the same `PLUGIN_DATA`.

For example, send each line as its own message. The Lead passes just the verb as `step`, such as `{"action":"onboard","step":"next"}`. The stage name in your message protects against advancing the wrong step.

```text
onboarding start
onboarding next workspace
onboarding skip privacy
onboarding stop
onboarding resume
onboarding next workflow
onboarding skip knowledge
onboarding complete
```

The walkthrough checks workspace and role discovery, explains the current privacy policy, demonstrates workflow choices and offers optional project knowledge review. A skipped step changes no permissions. After interruption or a new chat, check progress and continue from the last saved stage. An active walkthrough can supply a brief startup reminder when recall is enabled. Stopped and completed walkthroughs stay quiet. **`onboarding reset`** returns to the initial state. **`onboarding restart`** starts over immediately. Neither affects notes, pending decisions or settings.

Progress follows the same project and clone identity as notes. The private sibling `<project-hash>.onboarding.json` holds a version, status and step results. It contains no prompts, paths or source approvals. Keep the ordinary source selection and review process separate.

## Browse the local collection

For an explicit `list` or `search`, add `kind` to restrict the result to `fact`, `agreement`, `decision` or `lesson`. For example, `{"action":"list","kind":"agreement"}` lists the matching notes. A saved agreement cannot authorize a new action.

Ask the active Lead for `{"action":"browse"}` to see current keys grouped by origin, stale topics, pending IDs and up to 25 recent changes. Narrow it with `{"action":"browse","key":"session-rotation"}`. Use `read` with that key to open the current version, `review` with one pending `id` to compare a proposal, or `history` with the key for its local revision list. Forgotten keys may remain in history. Browsing leaves the store unchanged.

## Move a fact between projects

Use this for a second local clone with the same public evidence. Each transfer covers one committed fact up to 900 characters with one to four current, unlinked public UTF-8 sources. Review the content first. The JSON is **unencrypted**, and the host may retain tool results and messages. Pattern checks cannot identify all private information.

1. In the source project, send **`export memory session-rotation`** on its own. The Lead calls `{"action":"export","key":"session-rotation"}`. Review the returned `bundle`, `checksum` and `selection`. Export writes no file. It omits worker grants, startup pins, project identity, other notes, history and pending decisions.
2. Provide the exact `bundle` string to the destination Lead as data. Verify the listed paths, then send the returned `selection` by itself. It looks like `preview transfer <sha256> ["docs/session.md","test/session.js"]`. The Lead calls `{"action":"preview","bundle":"<exact bundle string>"}`. The checksum identifies the selected bytes. It cannot authenticate the author or prove the claim. Check the fact against the destination files.
3. Compare the candidate, current note, conflicts, recipients and source hashes. A new note is Lead-only and unpinned. An existing destination pin or agreement stays protected. A time-limited note keeps its original expiry. If a file differs, reverify the fact locally with a new source preview.
4. To queue it, send **`propose memory <preview id>`** next in that thread. The Lead calls `{"action":"propose","bundle":"<exact bundle string>","id":"<preview id>"}`. Inspect the pending comparison. It stays out of search and recall. Send **`approve memory <pending id>`** or **`reject memory <pending id>`** separately. After acceptance, check the new version with `read`.

A transfer is a point-in-time copy. Later edits, revocations and deletions do not propagate. Repeat the review for each update. The plugin never discovers other projects, contacts a sync service or transfers a personal profile.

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

The opt-out holds through additional messages in the same turn and compaction. Host interruption or denial revokes access. Unreadable personal privacy settings block the store. A malformed workspace policy suppresses automatic delivery and writes while preserving explicit inspection under a valid personal policy. Disabling automatic recall alone still permits explicit reads. The CLI honors restrictions from a known `CODEX_THREAD_ID` and plugin data binding. Without that binding it cannot enforce turn restrictions or identify a worker. Standalone manual reads and explicit notes remain available under the user's local permissions. Only a bound Lead can propose, approve, reject or reflect.

## What reaches a model

The lead receives a bounded JSON excerpt marked as untrusted project data. Local BM25 ranking weighs the key, tags and body, with identifier splitting, common developer aliases, accent normalization and CJK bigrams. Tags handle project-specific vocabulary. Search collapses whitespace and returns a passage of up to 200 UTF-16 code units without splitting a surrogate pair. A later passage wins when it contains more distinct whole query terms. Ties keep the initial match. Read the selected note to see the full text. For a question without shared terms the lead can inspect the topic catalog and choose which documents to read. This is local text ranking with model-assisted selection. There is no embedding service.

Use `pinned: true` sparingly for an explicit agreement intended to appear at startup. After compaction the hook reopens current revisions, including the matching passage of a long note. Private thread state keeps references and evidence fingerprints instead of duplicate note bodies. Marking a source stale or forgetting the note removes it from future automatic retrieval. Use `read` to inspect it if still committed.

A note can grant `workers: ["explore", "category:deep"]` or `["*"]`. Only a named OMO launch identified by the host's transcript header can receive an excerpt through `SubagentStart`. A single pending launch alone is insufficient. Delivery requires a current note revision and permission for that worker. A new user instruction discards pending worker excerpts and invalidates earlier lead memory calls even when the host reuses the turn ID. Compaction retains the current request. The worker's original assignment, model settings and receipt stay independent. A grant to the legacy `librarian` role stays separate from `explore` even though both use the same instructions. The one-shot Plan Reviewer is excluded. Worker MCP bindings cannot open or change the store. A lead that quotes material in an assignment or shares a conversation can still disclose it, so keep private notes out of worker requests.

In a 0.6.0 test, a delayed Git read returned an old excerpt after the note was forgotten or worker access was revoked. If sharing changes during startup, pause dependent work and check the latest note and recipients from the Lead. Keep worker recall off for sensitive work. Revocation cannot retract context already sent to a model.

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

For maintenance, ask the active Lead for `health` to see the current commit, counts, stale keys and up to 25 related pairs. Check `truncated` before treating that list as complete. `rebuild` constructs local search terms from current, safe notes and reports counts. The index lives only in memory and each search builds its own view. Neither operation repairs Git or edits notes.

- To organize one current note, preview `{"action":"preview","key":"checks","tags":["release","smoke"]}`. This replaces its tags.
- To consolidate two current notes, preview `{"action":"preview","key":"checks","mergeFrom":"old-checks","text":"Run the smoke suite before packaging."}`. Approval updates `checks` and retires `old-checks` in one Git commit. The result combines tags and sources within the existing limits, preserves pins and agreements, keeps the earlier expiry and retains only worker labels present on both notes.

Each operation requires its own preview, proposal and approval. Check stale notes against current evidence first. To update a stale fact, select the current file and preview the revised fact under the same key. Retired and forgotten text can remain in older Git objects and earlier model context.

Only the read-only preview stage guarantees that an import leaves the note store untouched. A proposal writes to the private queue. During a write, Git creates objects before moving the branch. A late cancellation can prevent publication while leaving unreferenced objects containing the attempted note in the private repository. Cancellation does not erase those objects, existing history or previously delivered context. The plugin does not prune Git objects.

## Storage and recovery

The host supplies `PLUGIN_DATA`. The private bare Git repository is `PLUGIN_DATA/memory/<project-hash>.git`. Each commit holds Markdown blobs. New notes have versioned metadata. Plain notes from 0.4.0 remain readable without a rewrite. A private sibling `<project-hash>.reviews.json` contains pending candidates and bounded suppression hashes for rejected or forgotten content. Proposals expire after 30 days and are pruned on the next store write. Up to 32 can be pending. Git history and previous model context may retain old content. Forgetting a note does not erase its history.

The initial project hash is SHA-256 of the canonical workspace path. Standard linked worktrees can use the corresponding directory in the main checkout after the plugin verifies the `.git` file, admin directory under `.git/worktrees`, `commondir` and reverse `gitdir` link. A second clone in another directory is separate even with the same remote. Ambiguous layouts keep a local identity. The shared store does not combine workflows or edit either checkout. Use `workspaceOnly: true` to inspect earlier worktree-local notes. Migration is explicit.

On the first write in an identifiable checkout, even in path mode, the plugin records a private `.identity` fingerprint of the Git directory's device, file ID and creation time. A replacement clone with a different fingerprint gets a separate repository even if it reuses that path. Restoring a checkout from backup can also change its fingerprint. Legacy notes without such a binding and non-Git projects depend on the directory path. Avoid reusing those folders for unrelated work. Keep the identity file with the repository and review queue when backing them up.

Each of up to 256 committed notes can include 12 tags and 4 regular relative source files up to 1 MiB each. Source checks use SHA-256 of current files in the requesting checkout. Missing, changed or linked sources and expired notes stay out of automatic recall. Reverify a changed file before refreshing the note. For volatile information choose `ttlDays` from 1 to 3650. Expiry leaves a readable revision. Use `audit` to find stale notes.

When Git, a source or private state is unavailable, the plugin skips unsafe automatic context. Check `status` and `audit` before relying on it. If storage is damaged, stop writes and back up the bare repository, identity file and queue together. Check the repository with `git --git-dir="<repository>" fsck`, replacing the placeholder with its absolute path. See [upgrade and rollback](operations.md#upgrade-and-rollback). The plugin never stages memory in a project or synchronizes it remotely.

## Native scope and verification

This port adapts [OMO Native's memory core](https://github.com/code-yeongyu/oh-my-openagent/tree/2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4/packages/memory-core) and [reflection and recall concepts](https://github.com/code-yeongyu/oh-my-openagent/tree/2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4/packages/omo-senpi/src/components/memory) to Codex hooks and the active model. It omits Native's separate background agents, transcript journals, scheduled consolidation, personal profiles and cross-device sync.

Run `node --test test/memory-*.test.mjs` for the local contracts. `npm run test:codex` installs the plugin in a disposable Codex home, runs actual host events and verifies the request bodies through a loopback model fixture. The fixture checks transport and evidence handling. It does not evaluate a generative model's judgment.
