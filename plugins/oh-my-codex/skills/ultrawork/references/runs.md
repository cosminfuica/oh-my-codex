# OMO run protocol

Discover `oh_my_codex` tools by their short names. Only the lead changes shared state. Start with `omo_status({})` to locate existing plans and keys in the project. A key is a stable slug. A second start with the same definition is idempotent. Inspect the run and its scope before resuming it.

After compaction or a handoff, read `omo_status` with `{"key":"export","detail":"ledger"}`, using your own key. Each page is in chronological order. While `ledgerPage.nextBefore` is non-null, pass it as `before` with the same key and detail for the preceding page. Use `limit` (1–50) for smaller pages. Reconstruct the sequence from the oldest page forward and reconcile it with live files and worker status. Treat earlier notes as observations to verify.

## Ultrawork

For ordinary `ulw` use `omo_workflow` with a goal and one or more task nodes. One cohesive change can be a single node. Set `independentReview` when the user asks for strict review or a HEAVY implementation has a written ulw-plan. One or two criteria suffice for LIGHT. Use at least three distinct criteria for HEAVY, covering the primary outcome, a named adjacent regression, edge and adversarial behavior. If risk increases, `upgrade` with a new `tierReason` and any extra `nodes`. The tier only increases.

```json
{"action":"start","key":"export","mode":"ulw","objective":"The CLI emits a CSV that parses correctly with quoted fields. Run the CLI with the fixture and inspect parsed rows in .oh-my-codex/evidence/export.txt.","tier":"light","tierReason":"Extends an existing serializer without new boundaries","nodes":[{"id":"csv","prompt":"Fix export and cover quoted fields","writes":["src/csv.ts","test/csv.ts"],"criteria":["CLI round-trip preserves a quoted row"]}]}
```

Claim the node with `omo_task` before starting it. Record observations per criterion, including `surface`, `invocation`, nonempty `artifacts` and `cleanup`. Use a single observation string for `evidence` and a list of workspace-relative paths for `artifacts`. For a single criterion you can include them directly on `complete`. The last task requires `review` describing the diff, diagnostics and evidence check. An independent gate also requires `reviewer` with the actual separate agent id and `verdict: "confirmed"`. Read the updated ledger and status after completion.

```json
{"action":"complete","key":"export","id":"csv","attempt":1,"surface":"cli","invocation":"node cli.js export test/quoted.json","evidence":"Independent CSV parser returned the original three fields","artifacts":[".oh-my-codex/evidence/export.txt"],"cleanup":"Process exited, no service or temporary files left","review":"Re-read the escaping branch and test. Type check passed and parsed records match."}
```

For an independent Ultrawork gate, finish the claimed work and record all evidence first. From `omo_status` use the matching `running[].reviewPrefix` plus a unique tail as the `omo_role` task name, especially when several checks are active. Keep reviewer notes outside the task's writes and captured files. Any changed output, new capture, pause, interruption or veto needs fresh verification after authorized resumption. A capture first named on `complete` must already exist unchanged when the reviewer starts.

Request a fresh `gate-reviewer` through [agent dispatch](agents.md). Ask for `APPROVE` or `REJECT` on the first line followed by the evidence. Wait for the worker to stop and verify its report. Pass the exact returned handle, such as `/root/omo_gate_reviewer__deep__final_gate`, as `reviewer`. Bound Codex calls require an observed launch and an affirmative reply. If review is missing, ambiguous or negative, report the gap and obtain a fresh review after resolving any blockers. A standalone CLI can record an externally reported id but cannot attest it.

Final review checks earlier artifacts and produced outputs. Declare and claim the paths a later task will revise before making those changes. Other outputs must still match their verified state.

An evidence record is a claim tied to files. Capture actual output and inspect it. Never fabricate files or claim a missing review. Use `block` and report any unverified result. Use `omo_loop` for the separate `ulw-loop` protocol.

## Resume from notes

Append a finding with `omo_task` action `note`, the run key, task id, current attempt and an `evidence` string. After compaction, read `omo_status` with the owned key and `detail: "notepad"`. Pass each `ledgerPage.nextBefore` as `before` until null. Read pages from oldest to newest and reconcile the latest user request with the current claim. The full ledger also includes the other events.

If you need a temporary Markdown notepad on a POSIX host, run `mktemp -t ulw-$(date +%Y%m%d-%H%M%S).XXXXXX.md` as a single command. When Codex reports the Bash result, the compact hook can restore the path of that same file in the host temp directory for this turn. Never guess a missing path. Leave requested outputs in durable storage.

## Example graph

Call `omo_workflow` with this shape, substituting the actual objective, files and checks.

```json
{
  "action": "start",
  "key": "export-csv",
  "name": "Export a valid CSV from the CLI",
  "mode": "graph",
  "nodes": [
    {"id":"format","prompt":"Implement escaping and test quoted cells","writes":["src/csv.ts","test/csv.ts"],"category":"unspecified-low","criteria":["Parse the exported row with an independent reader","Cover commas, quotes and empty cells"]},
    {"id":"docs","prompt":"Document the export invocation","writes":["README.md"],"category":"unspecified-low","criteria":["Run the example"]},
    {"id":"verify","prompt":"Verify the installed CLI produces the documented CSV","role":"gate-reviewer","dependsOn":["format","docs"]}
  ]
}
```

1. Call `omo_task` with `{"action":"claim","key":"export-csv","limit":2}`. Use a limit within the host's available slots. Read `assignments`. Each includes the attempt, scoped message and suggested effort. A claim reserves work and returns a brief. It does not launch a process.
2. Follow [Codex agent dispatch](agents.md). Use the exact `spawn` object on named hosts, including the permitted model and effort. Check the returned handle and confirmed delivery in `omo_status` detail `workers`. On UUID hosts use the marked `dispatch` with a fresh context. Treat prior results as claims. Use `omo_task` with `action: "assign"`, `key`, `id`, `attempt` and `worker` for the real agent id. Record a finding with `action: "note"` and `evidence` instead of `worker`.
3. Record each acceptance result with `omo_task`. For example, `{"action":"evidence","key":"export-csv","id":"format","attempt":1,"criterion":1,"result":"pass","evidence":"Python csv.reader returned the original row including the quoted newline","artifacts":[".oh-my-codex/evidence/csv.txt"]}`. Number criteria from one. Artifacts are optional existing files under the workspace. Record failures as `fail` or `blocked`. Rerun stale checks. Keep credentials and raw sensitive data out.
4. Call `omo_task` with `action: "complete"`, `key`, `id`, `attempt` and a concrete `evidence` summary. A single criterion with no prior record can supply the observation and artifacts here. An execution plan also requires `verdict: "confirmed"` and `review` describing independent QA. For an unmet check, use `fail` (retryable) or `block` (cannot proceed) with evidence. Read the resulting `ready`, `running` and `gaps`, then claim again.
5. Check `omo_status` by key with `detail: "nodes"`, `detail: "ledger"` or a specific `id`. Use `omo_workflow` with `key` and `action` set to `pause`, `cancel` or `resume`. Use `retry` with `id` and `reason` after a failure or lost worker. Use the host interrupt control for each active handle in `workersToStop`. Verify the previous lead and workers have stopped before an explicit cross-thread `takeover: true`. Reclaiming a task starts a new attempt. A later old result cannot complete it.

## Tool fallback

If MCP is unavailable and the task allows local file writes, run `node "<plugin>/bin/omc.mjs" status` from the project root. Resolve the plugin root three levels above this reference directory. The CLI accepts the same JSON via stdin with `node "<plugin>/bin/omc.mjs" task -` and similarly for `workflow`, `role` and `research`. Never interpolate untrusted prose into shell code. Use one workspace and thread throughout. Memory and automatic continuation require the installed integration. In a read-only session keep an explicit checklist in context and state that it was not persisted.
