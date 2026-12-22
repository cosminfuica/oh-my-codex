---
name: debugging
description: "Run OMO's hypothesis-driven debugging loop for hard-to-reproduce failures, flaky tests and regressions."
---

# Debug with discriminating observations

Pin a failing command, input, version, environment and expected result. Save the first meaningful failure and reduce it without losing the symptom. Compare with a known-good case while varying one input at a time.

Maintain a small table of hypotheses, predictions, probes and observed values. Pick the next probe by how many hypotheses it can eliminate. Trace data from the first boundary where the bad value appears. Prefer existing logs and reversible local instrumentation. For timing issues, compare an instrumented and uninstrumented run and measure the failure rate over repeated trials.

Use the [flaky triage protocol](references/methodology/03-flaky-triage.md) for intermittent failures. Choose the appropriate runtime guide for [Node](references/runtimes/node.md), [Python](references/runtimes/python.md), [Go](references/runtimes/go.md) or [Rust](references/runtimes/rust.md). For source-level breakpoints in a task-owned local process, the [DAP client](references/tools/dap.md) runs in Node and includes a fixture adapter. The fixture adapter proves protocol behavior only. Without a debugger use the project's runner and temporary probes in a disposable copy. Record which debugging evidence remains unavailable.

If repeated fixes fail, change the observation method. Check assumptions at an independent boundary, reproduce on a clean disposable fixture or isolate the introducing change from history. Keep credentials and unrelated user data out of traces.

For a suspected race, [model the event order](../programming/references/tla.md) and force a failing schedule in the public path. If access, cost or missing hardware prevents an end-to-end run, separate the input you observed, the last confirmed runtime boundary, the independently verified output and the remaining uncertainty. Preserve the smallest safe reproducer.

Use [escalation](references/methodology/05-escalate.md) to reconsider a stalled hypothesis, then [verify the fix](references/methodology/06-fix.md).

Demonstrate the regression check fails on the old behavior and passes on the fix. Rerun the original user journey, adjacent negative cases and the smallest wider suite. Remove probes and temporary resources, then report cause, evidence and any remaining uncertainty.
