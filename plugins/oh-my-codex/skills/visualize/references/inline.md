Use current Codex tools, permissions and project instructions. Resolve skill-relative scripts from the installed skill directory and run them through the host shell. Follow the repository’s tools and conventions when they differ. Never install software, stage, commit, publish, message others or change settings without authorization.

## The loop

Do these in order. Never show a page you have not looked at.

1. **Data: load `data-scientist`.** Compute every figure at its source, at the grain the reader needs: SQL in the database when the data lives in one, DuckDB or Polars over files, and only the aggregate the chart draws comes back. Follow its `references/visualization.md` for which chart answers which question, where a day starts, and the cross-check. Keep the query: every number on the page must trace back to it.
2. **Design: load `frontend`.** Use it for hierarchy, type, spacing and states. `frontend` exempts an inline page from its `DESIGN.md` gate, Lighthouse audit and research lanes, and the constraints below replace them: the page brings no palette or fonts of its own and uses the host theme when available.
3. **Build one self-contained page** under the constraints below and the Draft guard in `frontend`. Give each role its own class name, prefixed or scoped under its chart's parent selector: a short global class such as `.k` that a KPI grid and a bar segment share styles both, and lifted every cache bar off its baseline in one shipped page.
4. **Lint before you render.** With Bun available, run `bun $SKILL_DIR/../frontend/scripts/perfection/check-draft-guard.ts <page file>`, where `$SKILL_DIR` is this skill's own directory, the folder containing this SKILL.md (the script ships with `frontend`, next to this skill; write a page you built as a string to a file first). Exit 1 means a coloured edge bar, an accent outline, promotional filler copy, an emoji icon, a hype badge, or a hard-coded vanity stat is in the page: remove it and rerun. If Bun is unavailable, inspect the same patterns manually and disclose that the script did not run.

5. Preview at narrow and wide sizes in the available Codex browser or host preview. Check both supported themes and the console. Record the observed measurements and fix layout problems.
6. Present the page in an available host preview or link the local HTML file.

## Constraints of an inline page

- **No network.** Inline every script, style, font and image (`data:` URIs); the sandbox blocks every request, so a CDN library leaves a blank chart. Draw with hand-written SVG when a library cannot be inlined.
- **Theme.** Define local CSS variables for background, foreground, muted, card, border and accent. Respect the host palette and use prefers-color-scheme with readable defaults.
- **Part of the reply, not a card.** Fluid width, no outer padding, border or banner. Give charts fixed pixel heights, not heights that scale with the width. Draw bars as HTML elements in a fixed-height container, each sized as a percentage of it, not as a fluid SVG stretched with `preserveAspectRatio="none"`, which stretches its text and strokes too. Put axis labels in HTML, positioned by percentage: centre the inner labels on their tick, but align the first label's left edge and the last label's right edge to the chart's edges, or both clip at 390 px.
- **Readable without scripts.** On the web a page first renders with scripts off, until the reader presses Run page. Put the figure itself in markup or SVG, and use scripts only for interaction.
- **Traceable.** Show how the numbers were computed in a small, muted "How this was computed" block (the query or aggregation), and state caveats near the figure when they change how a number reads: dropped rows, a partial window (today's unfinished day, marked on its own bar with a lighter fill or hatch and a label, not only in a subtitle), a small sample. Name the second source the figures were checked against.
- **Designed empty and error states.** No data, or a failed query, is stated in the same visual language, never as a blank frame.

## Before you show it

- The title states the finding, not the dataset name.
- Axis labels carry units, numbers use tabular figures and a sensible precision, and nothing clips at 390 px.
- The series colors separate in both themes, and the console is clean.
