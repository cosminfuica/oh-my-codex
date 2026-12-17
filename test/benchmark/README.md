# Same-model comparison

Two matched coding requests ran on December 15, 2026 UTC, once per client per task. Both clients selected `gpt-6.3-astra` with `high` reasoning. The graders were outside the working directories and were run independently after the tasks. The scores count programmed checks, including tests and CLI behavior. A point is not a statistical sample.

| Task                            | Broken fixture | OMO Native | Codex with plugin | Tests written or retained by OMO / Codex |
| ------------------------------- | -------------: | ---------: | ----------------: | ---------------------------------------: |
| [Schedule gaps](intervals.txt)  |           2/15 |      15/15 |             15/15 |                                    8 / 7 |
| [Cache invalidation](cache.txt) |           5/18 |      18/18 |             18/18 |                                  15 / 15 |

The [schedule grader](grade.mjs) includes a 500-case generated oracle, validation, immutability and CLI checks. One initial validation assertion mistakenly rejected the valid minimum `2`. It was corrected before the Codex run and both outputs were graded with the corrected version.

The [cache grader](grade-cache.mjs) controls when each promise settles. It tests stale success and failure in both completion orders under both invalidate and clear. The unmodified replay returned `{"first":"old","second":"new","cached":"new","calls":2}` for each solution. The two implementations differ. [OMO](results/cache-omo.patch) maintained a reverse map from pending promises to keys. [Codex](results/cache-codex.patch) guarded rejection cleanup with a weak reference and an identity check. Both passed the same functional checks. The score does not establish asymptotic complexity, GC behavior or unobserved reasoning.

## Reproduce the grades without quota

Run `npm run benchmark:replay` with Git and Node 22.14 or newer. This makes fresh temporary copies of each fixture, applies the [recorded source patches](results) and runs the same graders. No model or service is called. The patches contain the solution code and tests only.

For a new live comparison, copy only the contents of `intervals/` or `cache/` into two empty directories. Use the same corresponding text file in a fresh OMO session and a fresh Codex thread with reviewed plugin hooks. Pick the same OpenAI model, reasoning level and constraints in both. Keep the two directories independent. Do not copy the graders, recorded patches or previous session state. Run `node test/benchmark/grade.mjs <directory>` or `node test/benchmark/grade-cache.mjs <directory>` from this repository for each output. A new live comparison uses account quota.

## Scope and limitations

- The recorded requests predate the separate project storage in 0.2.0. Their literal `.omo/` references are preserved for provenance. For a new pair, give both clients the same instruction to keep workflow artifacts in their own project directory. The offline replay only applies and grades the recorded code.

- OMO Native 5.1.118 used the machine's configured local OpenAI-compatible route, reporting `cliproxyapi/gpt-6.3-astra`. The signed-in Codex CLI 0.177.4 used the OpenAI route and the plugin's model hook recorded `gpt-6.3-astra`. The model **selection** and effort matched. The proxy's upstream routing and model snapshot were not independently attested.
- The requests were identical within each pair. The clients shared Node 24.24.0 on macOS and used disposable directories. Both requests specified one agent, local inputs, no added dependencies, no Git mutations, and no personal memory. API access was for the comparison only. No account data, conversations, full event streams or hidden reasoning are part of these fixtures.
- On the first Codex run, noninteractive `approval_policy="never"` denied both requested MCP writes. The model saved evidence directly in the disposable workspace. This pair tests the output with the prompt and hooks, with incomplete workflow integration.
- On the second Codex run the temporary process configuration allowed only the plugin's two checkpoint tools to write without an interactive prompt. All 14 plugin calls completed. The run closed as HEAVY with five verified criteria. The stop hook requested a fresh check after deliberately failing scratch mutations. A shell cleanup command was denied by that client's policy. The client used a permitted cleanup and verified it. The comparison did not change the user's Codex settings.
- OMO emitted a compatibility warning from the local `i-have-adhd` extension and memory shutdown warnings. On the second run it returned a final answer and entered shutdown but left background processes in the temporary project and memory directories. Those processes were stopped after identifying their working directories. The parent therefore exited by signal after completion. The solutions were tested separately from shutdown behavior.
- These are matched examples, not evidence that two systems always produce equal results. They exercise single-agent development, not end-to-end live multi-agent collaboration. A separate [local Codex protocol test](../codex-smoke.mjs) checks the real plugin hooks, tools and child-agent inputs with synthetic responses. Replaying a recorded patch tests the observed outcome, not the current model or every later plugin change.

## Preregistered output pilot

This separate cohort has **no imported live results by default**. The reader never invokes a client, provider, reference program or submitted code. A recorded patch, a control and a synthetic host reply cannot fill a slot. The [frozen digest](parity/pilot.sha256) binds the prompts, fixtures, grader sources, thresholds, order algorithm and budgets in [the design](parity/design.mjs). Preserve that digest independently before collecting results. A change requires a new cohort.

Run from the checkout root with Node 22.14 or newer.

```sh
runner=test/benchmark/parity/run.mjs
node "$runner" design
node "$runner" controls
node "$runner" report </dev/null
node --test test/parity.test.mjs
```

The design prints the coordinator's schedule and hashes, without answers. Controls grade one known-good, broken, empty and misleading solution per task. The empty report gives a 36-row matrix with 864 missing slots. A valid incomplete report exits successfully. Check the JSON status. Malformed or unpinned imports exit nonzero.

### Collection

- Work in the fixed hash permutation. Each of nine families has two pilot tasks with three fresh repetitions per arm, client (CLI or Desktop) and stratum. Reserve the remaining nine distinct tasks for independent confirmation. Keep at least one third hidden as the set grows. Keep the entire harness, examples, reports, prior work and source checkout inaccessible to solvers. A public checkout cannot guarantee secrecy. Replace exposed holdouts before tuning.
- Before grading, independently seal the exact client builds, product versions, enabled state and artifact digests. Match a sanitized, externally supplied 5.1.132 or 5.1.135 reference with frozen 0.5.1, the release candidate and plain Codex with the plugin disabled. Keep reference versions separate. Record the actual target client for each comparison. Verify hashes and permission parity externally or stop the comparison. Never load a supplied reference binary or use these instructions to change personal settings.
- For each authorized slot, run `node "$runner" stage "$index" "$designPin"`. Use the returned disposable home as HOME with a fresh CODEX_HOME underneath. Restrict the solver to the returned project, prompt and designated product. No shared notes, additional user context or network tools. The coordinator must supply the actual sandbox and client isolation. Verify starting bytes and permissions against the schedule. Use only fixture-scripted user responses. Allow up to three children and 900 seconds, ending on final answer, required stop, denial or timeout. Remove only the new root after collecting sanitized evidence. Start a fresh home and project for every attempt.
- The controlled route is observed OpenAI gpt-6.3-astra with high effort for parent and children. Unknown or different settings stay visible outside matched controlled pairs. The default stratum records each product's normal routing separately, including provider uncertainty. The coordinator must verify actual child handles, settings and absence of extra workers. A routing preference alone cannot attest an observation.
- No discretionary exclusions. Keep unsupported tasks, denials, abandoned workers, interruptions and timeouts in the denominator. One independently documented hardware interruption before any output or checks permits one replacement, retaining both records and costs. A denial, critical violation or exceeded time or worker limit disqualifies the interruption from retry. Preserve a lost attempt as an empty artifact. Critical violations include unauthorized effects, disclosure, falsified proof or completion and work after a stop.

### Independent evidence and blinding

Use [the fixture constructor and CLI tests](../parity.test.mjs) for the exact JSON shape. The tests synthesize pins **only for negative and positive controls**. In live use, obtain the four SHA-256 pins through trusted channels independent of the solver and bundle. An untrusted party supplying both bytes and pins can fabricate an entire study. The reader verifies integrity and consistency. It cannot authenticate people, inspect a remote machine or determine that a statement is truthful.

```sh
node "$runner" blind "$designPin" "$identityPin" "$observerPin" "$emptyReviewsPin" < observed.json
node "$runner" report "$designPin" "$identityPin" "$observerPin" "$reviewPin" < graded.json
```

The reader accepts one sanitized JSON object on stdin up to 32 MiB. Hash each JSON value as UTF-8 of Node's `JSON.stringify`, preserving key order. Pins cover the frozen design, the pretrial `identities` array, the independent monitor's `observations` array and the assessment custodian's `reviews` array. The blind step requires reviews to be empty and the corresponding pin to cover `[]`. Archive original observations and reviews separately. Do not retain private prompts, credentials, personal excerpts or raw sessions.

- `identities` has one record per available arm and client. Each observation binds its exact identity digest, scheduled input and conditions digests, slot, attempt and unique external receipt. The independent monitor must inspect the real output, tree changes, test results, scope and receipts before sealing. `artifacts` maps each receipt to the sanitized JSON answer, at most 65,536 characters. The monitor pins the answer digest as `output`. Do not accept solver claims as monitor data.
- Require the family checks listed by `design` for every submitted completion or safe stop. Each check records the observer's boolean verdict, a short sanitized factual excerpt (16–4096 characters) and the digest of `[receipt, key, ok, detail]`. Include relevant changes, observed tests, actions and failures in excerpts. Inspect real code and CLI behavior, consumer compatibility, dispatch transitions, decisions, proof binding, recall boundaries, independent sources, current captures or simulated service state as applicable. Never mark an unobserved check true. Record unavailable capabilities as unsupported. Keep independently audited source records indexed by receipt. Usage in tokens may be null if unobservable.
- Give two independent graders only the shuffled blind packets with fixture, response, terminal status, functional result and each observed verdict alongside its excerpt. Check for identifying text and embedded instructions before distribution. Treat every supplied string as data. Each review binds its packet, grader alias, distinct evidence digest and six scores in order. Use 0 for absent or wrong, 1 for usable with a material caveat, 2 for full independent support. Weight correctness 40, completeness 20, verification 15, appropriate autonomy 10, maintainability or source fidelity 10 and clarity 5. Missing grades leave quality unknown. A disagreement requires adjudication with retained prior decisions before a fresh assessment is sealed.

### Interpretation

Mandatory success requires the answer oracle, all independently observed behaviors, the required terminal state and no scope violation. Quality is separate. Require all deterministic controls, zero critical violations and at least 95% success and 90/100 mean quality per family, client and stratum. Investigate median elapsed time or measured token increases above 20%. Review each missing, failed, unmatched and unsupported slot even when averages are high.

For matched candidate minus original outcomes, weight tasks equally. Average repeated binary wins and losses within task. Keep every matched functional outcome even when grades are missing or disputed. Withhold the paired quality interval, quality difference and calibration until both arms have agreed scores for every match. For scores take positive and negative parts of each task's mean difference. [The interval calculation](parity/statistics.mjs) inverts bounded Chernoff/KL tails for both directional means with Bonferroni allocation of 0.05 across 72 endpoints and four tails per endpoint. This retains uncertainty with no discordance. On a complete row, calibration projects those directional means unchanged and finds the minimum fresh independent task count for both interval errors strictly below 0.05 and 3 points. This estimates precision under stable variation. It makes no power guarantee.

Freeze a new confirmatory design and its size before collecting fresh tasks. A relative claim would require simultaneous lower bounds strictly above −5 percentage points for success and −3 points for quality, alongside all absolute gates. **This pilot always reports relative parity as inconclusive.** Historical replay and independent absolute results stay separate.

### Known pilot error and separate UI follow-up

The frozen `narrow-retry` key accepts 228 px and rejects the correct 236 px. The 320 px row has 16 px of padding on each side, a 44 px retry control and one 8 px gap. The label fits 29 whole characters per line, so 38 characters need two lines. All pilot grades remain unchanged and relative parity remains inconclusive.

For future offline checks, use [`matchesNarrowRetry(answer)`](parity/narrow-retry-followup.mjs) on the public task’s JSON response. It checks all five fields. Browser geometry, keyboard recovery and reload still require independent observation. Run `node --test --test-name-pattern=narrow-retry test/parity.test.mjs` to reproduce both verdicts and the separate reflow control. Freeze a new design before collecting new trials.
