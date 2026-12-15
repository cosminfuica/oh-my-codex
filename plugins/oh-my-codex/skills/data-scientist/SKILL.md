---
name: data-scientist
description: "Use OMO's data analysis workflow for concrete CSV, JSON, Parquet, join or aggregation tasks that need reproducible results."
---

# Data analysis

Inventory files and inspect schema, size, row grain, key cardinality, dates, time zone and units before joining. Distinguish missing, empty and suppressed values. Keep raw inputs immutable.

Push filters and column selection into a local query engine already available for the format. Prefer a streaming scan or DuckDB over full materialization for large files, and a small transparent script for simple inputs. Keep sensitive data in its authorized environment. Use the host spreadsheet workflow for an editable workbook.

Use [placement](references/placement.md) to choose where to compute, then [engine selection](references/selection.md) to choose how. For frame pipelines, check the [Polars API and streaming rules](references/polars-lane.md). For a requested chart, read the [visualization protocol](references/visualization.md) before choosing the aggregation or plotting.

Record row counts and unique keys before and after each join, count unmatched rows and explain any multiplicative effect. Cross-check totals with a second method. State denominator, time window and exclusions for each metric. Reopen exported results and validate types, counts and a boundary record. Give findings first, then a short reproducible method and the limits of the data.
