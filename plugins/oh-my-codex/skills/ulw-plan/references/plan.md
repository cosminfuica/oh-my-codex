# Executable plan format

Use a short slug and one plan file. Include the outcome, existing behavior with file references, chosen design, non-goals, compatibility and rollback. The example below is also a valid input to `omo_workflow`. Replace its specifics.

```markdown
# Export CSV

The CLI should preserve quoted commas and newlines. Keep the default JSON output unchanged.

## TODOs

- [ ] T1. Add the CSV writer using the existing output stream
  - Depends on: none
  - Category: unspecified-high
  - Writes: src/csv.ts, test/csv.ts
  - Acceptance: Round-trip a field containing a comma with an independent reader
  - Verify: Reject an unwritable destination without reporting success
- [ ] T2. Document and exercise the CLI example
  - Depends on: T1
  - Category: unspecified-low
  - Writes: README.md
  - Verify: Run the example against a fixture and inspect the parsed output

## Final Verification Wave

- [ ] F1. Exercise the installed command and compare default output with the baseline
  - Verify: Inspect the CSV and JSON fixtures and check cleanup
```

Keep top-level labels unique. When a row under `## TODOs` or `## Final Verification Wave` has a label, every top-level row there needs one, with `F` labels only in the final wave. A missing or misplaced label is rejected with its line number, so no task is skipped silently. Use one field per line, plain comma-separated ids and concrete relative paths. Empty write scope means read-only. Without explicit dependencies the parser orders regular tasks sequentially. Use `Depends on: none` for independent units. Final verification defaults to all regular tasks. Include exact commands, edge scenarios, artifacts and cleanup in the task text or acceptance lines. Nested checkboxes and fenced examples are explanatory. `[x]` means verified, `[~]` means blocked.
