# frontend-detect: the after-build lint

Check `hover-layout-shift` in source and rendered results. Compare pointer hover and keyboard focus against rest. Reserve border width before interaction and keep spacing and type metrics stable. Confirm the result by measuring the control and its neighbors during interaction.

`scripts/detect/` is a typed TypeScript SDK that renders a page and lints what the browser actually drew: contrast against the painted background, the type scale in use, spacing, overflow, decoration tells, and copy tells. The rule logic is ported from the detector of [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0, Copyright 2025 Paul Bakaus) plus one reflow check from [changeroa/StyleGallery](https://github.com/changeroa/StyleGallery) (MIT); see `ATTRIBUTION.md` section 7.

It runs after the draft builds and before `$oh-my-codex:visual-qa`. `check-draft-guard.ts` stays the first lint on source; this one needs a rendered page and catches what source cannot show: a 4.2:1 table header in dark mode, an h1 followed by an h3, a heading that wraps one word onto its last line, a card that overflows at 390.

## Run it

The SDK takes an optional renderer. This example uses Bun.WebView. In Node, pass an authorized `renderer` to `detectPage` or use the CLI below.

```ts
const detect = await import(`${SKILL_DIR}/scripts/detect/index.ts`)
const findings = await detect.detectPage({ kind: "url", url: "http://localhost:5173/settings" }, {
  viewports: [{ width: 1440, height: 900 }, { width: 390, height: 844 }],
  reflow: true,
  config: { allowFonts: ["Inter"], designTokens: { radii: [8, 12] } },
})
if (detect.hasFailures(findings)) console.log(detect.formatFindingsText(findings))
```

- `detectPage(target, options)`: `target` is `{ kind: "url", url }` or `{ kind: "html", html }`. Renders at each viewport (default 1440 and 390) and returns sorted, de-duplicated findings.
- `detectFiles(paths, options)`: HTML files are rendered; CSS/SCSS/Less, JSX/TSX, Vue, Svelte and Astro files run the source-text rules.
- `lintSnapshot(snapshot, options)` / `lintSources(files, options)`: the pure rule engines, for a snapshot you captured yourself with `collectPageSnapshot` in your own Playwright or an authorized browser page.
- `renderer`: pass your own `Renderer` to reuse a browser you already drive; the default is `Bun.WebView` (system WebKit on macOS, installed Chrome elsewhere; `createWebViewRenderer({ backend: "chrome" })` matches the upstream engine most closely).
- Every finding carries `ruleId`, `severity` (`error`, `warning`, `advisory`), `category`, `message`, `fixHint`, and a `location`: an element (`selector`, `rect`, `viewport`), a source position (`file`, `line`, `column`), or the page.

Node runs the source checks without a browser. Use `--experimental-strip-types` on Node 22.14 through 22.17. File traversal skips links and refuses an explicitly selected link. Use exact targets in the authorized project.

```bash
node --experimental-strip-types "$SKILL_DIR/scripts/detect/cli.ts" --json src/styles.css
node --experimental-strip-types "$SKILL_DIR/scripts/detect/cli.ts" --playwright --json --reflow index.html
```

Use `--playwright` only with permission to execute a trusted project’s installed Playwright and Chromium. It loads the package from the working project only for page targets, launches a separate headless browser, uses a new page for each viewport and closes the browser on completion or failure. HTML and URLs can run scripts and load resources. Restrict them to the approved scope. Bun remains an alternative with `bun "$SKILL_DIR/scripts/detect/cli.ts" --reflow index.html`. Neither command installs a browser.

Exit 0 permits advisory findings. Exit 1 indicates an error or warning. Exit 2 indicates invalid input or a failed render. If no renderer is available, mark browser checks unverified and use the permitted Codex browser for manual checks.

## Config

`--config` (or `options.config`) takes JSON:

| Key | Meaning |
|---|---|
| `rules` | `{ "<rule-id>": "error" \| "warning" \| "advisory" \| "off" }` per rule |
| `allowFonts` | Families the project chose on purpose (Inter on a product that matches its platform); never reported as overused |
| `allowEasings` | Timing functions `DESIGN.md` names on purpose, such as an intentional spring |
| `designTokens` | `{ fonts, colors, radii, fontSizes }`; the `design-system-*` rules report values outside them and stay silent without them |

Waive one element with `data-detect-ignore="<rule-id> <rule-id>"` on it or an ancestor (upstream's `data-impeccable-ignore` is honoured too). A waiver needs the reason in `DESIGN.md`.

## Reading the result

- `error` and `warning` fail the gate: fix them before `$oh-my-codex:visual-qa`. `low-contrast` is an error here, stricter than upstream, because a contrast failure is never a taste call.
- `advisory` findings are review prompts (`hard-offset-shadow` on a page that chose neobrutalism, `bounce-easing` on a named spring). Record the decision; do not delete a deliberate choice to silence one.
- A finding you believe is wrong: rerun at the viewport it names and read the computed values it quotes. Waive it with the attribute only when `DESIGN.md` explains why.
