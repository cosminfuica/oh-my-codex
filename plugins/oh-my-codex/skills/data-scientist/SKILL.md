---
name: data-scientist
description: "Use OMO's data analysis workflow for concrete CSV, JSON, Parquet, join or aggregation tasks that need reproducible results."
---

# Data analysis

Inventory files and inspect schema, size, row grain, key cardinality, dates, time zone and units before joining. Distinguish missing, empty and suppressed values. Keep raw inputs immutable.

Push filters and column selection into a local query engine already available for the format. Prefer a streaming scan or DuckDB over full materialization for large files, and a small transparent script for simple inputs. Keep sensitive data in its authorized environment. Use the host spreadsheet workflow for an editable workbook.

Python, uv, DuckDB and Polars in the references are optional. For small local JSON inputs use Node with `JSON.parse`, `Map` and `Set`. For larger line-delimited JSON use `node:readline` and bound the working set. Check size and memory with `fs.statSync` and `os.freemem`. Never fetch tools, load remote extensions or transfer data without authorization. If no suitable parser is available for a format, identify the affected inputs and leave their results unverified.

Use [placement](references/placement.md) to choose where to compute, then [engine selection](references/selection.md) to choose how. For frame pipelines, check the [Polars API and streaming rules](references/polars-lane.md). For a requested chart, read the [visualization protocol](references/visualization.md) before choosing the aggregation or plotting.

Record row counts and unique keys before and after each join, count unmatched rows and explain any multiplicative effect. Cross-check totals with a second method. Reconcile the denominator against the full eligible population, including keys without events where required. State denominator, time window and exclusions for each metric. Reopen exported results and validate types, counts and a boundary record. Give findings first, then a short reproducible method and the limits of the data.
