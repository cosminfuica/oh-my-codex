---
name: visual-qa
description: "Verify an OMO web, terminal, printed or paginated result through representative captures, layout checks and a reproducible visual verdict."
---

# Visual QA

Read [the inspection checklist](references/checklist.md) for all ten dimensions, the two independent review passes, decision rules and before/after mode. Use [behavior evidence](references/behaviour-evidence.md) when a screen loads, saves, retries or restores state. Fix the test cases before editing. Include the longest labels and CJK text when relevant.

Capture a baseline using the user's actual surface. Compare the same content, state, viewport and scale after the change. Use representative long labels and empty states. For a fidelity request put matched source and result captures side by side.

| Surface | Inspect |
| --- | --- |
| Web | Narrow and wide layouts, light and dark if supported, overflow, focus, contrast, content hierarchy, keyboard, touch and loading transitions |
| Terminal | Narrow and wide columns, resize, wrapped Unicode, status updates, interrupted output, colors and final prompt position |
| Print or document | First, densest and final pages, clipped figures, split rows, repeated headers, page breaks, missing fonts and whitespace |

Combine objective checks of bounds and interaction with a second visual inspection of hierarchy, alignment and readability. A screenshot cannot prove a control works. Exercise real controls and confirm effects. Mark each material check passed, failed, unverified or inapplicable and name the capture or reproduction. Prioritize functional defects, separate taste judgments and repeat failed captures after fixes.

Record the build or content hash, capture time, viewport, state and scale for each image. Reject stale or mismatched captures even when the pixels match. Check the actual printed file for missing rows and page endings. Print styles in a screen preview alone leave pagination unverified.

## Capture tools

For each authorized web surface, run the [frontend detector](../frontend/references/perfection/detect.md) with reflow checks when available. Preserve its JSON beside the captures. Resolve errors and warnings on the relevant checklist items, then repeat those checks. On an interactive control compare the box and its neighbors at rest, on pointer hover and on keyboard focus. A `hover-layout-shift` finding warrants a check of border width, spacing and type metrics. If browser automation or the detector is unavailable, exercise the supported checks manually and identify missing measurements.

Resolve `SKILL_DIR` to this installed skill directory. Capture a real terminal transcript and the intended column count. The first helper checks ANSI-stripped visible widths and overflows. For a PNG reference and matching render, the second helper reports pixel differences and spatial hotspots. Check the actual images as well as the numeric result.

```sh
node "$SKILL_DIR/scripts/visual-qa.mjs" tui-check capture.txt --cols 80
node "$SKILL_DIR/scripts/visual-qa.mjs" image-diff reference.png actual.png
```

Treat terminal widths as estimates from column zero with eight-column tabs. `uncertain` flags non-ASCII or control content. ANSI stripping cannot replay cursor motion, and fonts, emoji support and ambiguous widths vary. Confirm the final grid in the target terminal. Supply a UTF-8 snapshot up to 1 MiB.

Use static, non-interlaced 8-bit grayscale or RGB PNGs with optional alpha (up to 128 MiB, 32 megapixels and 8,192 chunks, no color-key transparency). A size mismatch yields `similarityScore: null` and counts only the overlap. Recapture before scoring. Inspect `diffPixels` even for a rounded score of 100.
