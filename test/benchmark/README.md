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
