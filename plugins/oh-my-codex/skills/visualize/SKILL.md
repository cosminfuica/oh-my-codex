---
name: visualize
description: "Render an explicit OMO request for an explanatory diagram, chart or interactive local HTML visualization."
---

# Make evidence visible

For inline pages, follow the [build and inspection procedure](references/inline.md). Use the host's available renderer and an equivalent manual check if Bun is unavailable.

Choose the smallest visual that answers the question. Use a table for lookups, a plot for trends, a dependency diagram for order and an interactive view for changing assumptions. Keep a direct statement of the conclusion near the data.

Use the host's visualization tool when available. Otherwise produce self-contained local HTML with inline styles and local data, no analytics or network dependency. Escape user text, label axes and units, expose source and time range, supply an accessible textual or tabular equivalent, and make any controls keyboard operable. Avoid hiding critical context in tooltips.

Verify key values independently. Render at narrow and wide sizes, exercise filter and reset states, inspect overflow and ensure the saved file works offline. Deliver the verified file or inline view with a short explanation of what it shows.
