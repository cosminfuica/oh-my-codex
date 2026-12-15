Before `start`, say the plan in a few lines: the nodes and the file each one writes, a reason for every category above `quick`, and the check that will prove the deliverable. When results change the picture, replan out loud instead of drifting node by node.

## Sizing and decomposition

**Scale to the ask.** "Look into X" or "fix these" gets a few nodes and a check you run yourself. "Thorough", "all of them", an audit, or mass research gets a wider fan-out and one of the heavier verification patterns below. When unsure, start small: a settled run shows whether more is needed, and `amend` adds it without redoing what finished.

**One node per independent piece.** Trace each node to a part of the request that can succeed or fail on its own, and invent no parts the request does not have. Parallel `quick` nodes beat one big node when the work divides into pieces with disjoint write scopes that can each be checked alone. Keep work in one node when the pieces would share a write scope you cannot untangle, when it is one coherent judgment that needs the whole problem in view (a design decision, a root-cause diagnosis), or when briefing a piece would cost more than doing it. Two unordered nodes are not a dag: use plain parallel `task` spawns.

**One node owns one deliverable end to end:** the change and its proof. A node that only writes code and a node that only tests it serialize on the same files and double the coordination cost.

**Chain per item; hold a wave only for cross-item work.** When item i's next stage needs only item i's result, chain `a-i -> b-i` so each item moves on the moment it is ready and a slow item delays only itself. Make a stage wait for a whole wave only when it needs every result together: dedup or merge across the set, an early exit when nothing was found, a comparison between items. One fan-in node then carries n + m edges instead of n x m.

**Fan in through files.** A fan-in or synthesis node reads the bounded report each producer wrote, never N raw outputs, and starts cheap (`quick` or `unspecified-low`) unless the merge itself needs judgment.

**Mass harvests shard items into nodes.** When a scan must cover thousands of files or sources, each `quick` node owns a batch of ~50-200 items and writes ONE bounded file report (<= 5k tokens), so `N_nodes = ceil(total_items / items_per_node)`.

## Category routing

Select a category by the work involved. Use `unspecified-low` when unsure. A profile can select its own listed Codex model and reasoning effort. Send the claim’s `spawn` arguments on named hosts.

1. **`quick`** - mechanical or pattern-following work.
2. **`unspecified-low`** - small but not mechanical: a few files, or a judgment call a template cannot make.
3. **`unspecified-high`** - a standard multi-file feature or fix with real integration surface.

Specialty categories are chosen by the kind of work, never by difficulty:

| Category | Route a node here when |
| --- | --- |
| `visual-engineering` | Frontend, UI, styling, animation. |
| `writing` | Docs, prose, technical writing. |
| `git` | Authorized version control work. |

| `deep` | Hairy debugging or cross-module reasoning a ladder rung could not hold, where the mechanism must be traced before it changes. |
| `ultrabrain` | At most ONE node per graph - the single genuinely hard reasoning problem everything else depends on. |

A graph whose every node is `deep` pays the most expensive worker for mechanical lanes.

## Write scopes and capacity

Each edge expresses a dependency. Write the actual handoff to an agreed file or return it to the lead for a verified summary. The next brief includes a short summary of predecessor outcomes, never the entire artifact.

- **Disjoint write scopes or serialize.** No two nodes that can run in parallel may edit the same file: chain them with `dependsOn` or merge them into one node, and declare each node's read/write scope inside its prompt.
- **Self-check before `start`:** every `dependsOn` id exists in the graph, there are no cycles, and no node depends on something it does not consume.

Use the smaller of the host's available slots and the plugin's configured concurrency. The default claim capacity is four. Reduce it to match real independent work. Split large inventories into bounded graphs and merge only verified summaries.

## Graph or conversation

Use graph edges for staged work that hands off files. Use named Codex agents and follow-up messages for live debate. For [research](../../ulw-research/SKILL.md) use the claim ledger to track competing evidence. Separate harvest, verification and synthesis, keeping provenance through every reduction.

**Open with the angles the topic has, then grow until dry.** Enumerate the distinct angles you can name - source territory, sub-question, entity, time window, competing approach, adjacent field - and give each angle one harvest node. A broad topic has dozens and a narrow one a handful; padding the list buys queue time, not coverage. When a run settles, read the leads its nodes left open, deduplicate them against every lead already seen (not only the confirmed ones, or rejected leads return every round), and `amend` the run with one harvest node per new lead. Stop when a round adds nothing new under ulw-research's convergence rules. A run that stops after its first harvest collected breadth and no depth.

**Each harvest node**, angle or lead, writes `<session-dir>/waves/<run-key>/harvest-<a>.md`, where `<a>` is the node's index in the run: every claim tagged `OBSERVED: <URL | file:line | command>`, and anything the node only remembers listed as a LEAD in its EXPAND tail. Route broad sweeps and per-item batches to `quick`, angles needing a judgment call to `unspecified-low`, cross-territory angles to `unspecified-high`, and keep `deep` / `deep` for the few contradictions that need them. Honor a user's literal routing words ("quick", "deep", "all quick") exactly; a bare "deep" means `deep`.

**Verify what the deliverable rests on.** One verify node per cluster of related angles re-opens the `OBSERVED:` sources behind the claims the synthesis will use, runs the counter-search on them, and fails any claim whose observation it cannot reproduce. Give every angle its own verify node only when the user asked for claim-by-claim rigor.

## Node prompt contract

A node sees only its prompt: no conversation history, no way to ask you anything. Paste the exact paths and facts it needs, and nothing it cannot act on. Every node prompt carries, in this order:

1. **TASK** - one imperative sentence naming the deliverable.
2. **DELIVERABLE** - the concrete artifact returned: files changed, the exact report shape, the evidence produced.
3. **SCOPE** - what the node may read and what it may write, with exact paths. Name what is out of scope when a neighboring node owns it.
4. **VERIFY** - the check the node runs on its own work before reporting: the literal command and its expected result. A conclusion comes from probing a source, reading the file, or running a tool, never from plausibility or recall.
5. **STOP WHEN** - the single observable condition that ends the node's run.

Make PASS/FAIL decidable from the prompt alone ("exit code 0 and `dist/index.js` exists", never "check it works"), and say what to do rather than what to avoid.

## Verification

Node outputs are claims. Before you report done, prove the deliverable with a real check: the test command, the build, the endpoint call, the file itself. Run it yourself when it is one command. Give it a verification node only when the check is long, splits into parallel parts, or needs a fresh context; that node's prompt names the exact invocation and the binary observable that decides PASS vs FAIL. A node that builds on an upstream result re-checks the specific facts it depends on (the file exists, the symbol is exported) before trusting them.

A paginated deliverable - PDF, DOCX, deck, print HTML - is verified by its rendered pages, not by file size, keyword grep, or page count. Render EVERY page to an image and inspect each one for blank or near-empty pages, wrong page breaks, orphaned keep-together blocks, split tables, and clipped text, then fix and re-render until the pages are clean. Sampling a few pages is not verification: the defect sits on the page nobody opened.

Heavier patterns, for when the user asked for thoroughness or a wrong answer is expensive:

- **Adversarial verify** - a few independent skeptics per claim, each prompted to refute it and to answer "refuted" when unsure. Keep the claim only if most of them fail.
- **Perspective-diverse verify** - give each verifier a different lens (correctness, security, does-it-reproduce) instead of identical refuters.
- **Judge panel** - several independent attempts at a hard design, scored by parallel judges, then synthesized from the winner.
- **Loop until dry** - for discovery of unknown size, keep adding finders until two consecutive rounds return nothing new, deduplicating against everything seen.
- **Completeness critic** - one last node that asks what was not covered: a modality not run, a claim unverified, a source unread.

When you bound coverage (top-N, sampling, no retry), say what was dropped.

## Failure playbook

Read `omo_status` with `key` and `id` to inspect the failed attempt. Use `retry` with a reason after diagnosing a failure. Use a host follow-up while a worker is alive, and `amend` for a pending node. A later result from an earlier attempt is stale. Keep unrelated branches moving. Empty capacity says nothing about whether a particular worker has stalled. Stop or cancel only for a concrete reason and verify that the process actually stopped.
