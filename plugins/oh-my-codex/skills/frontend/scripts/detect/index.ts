/** The frontend detect SDK's public API: everything below is for callers outside this repository (a skill script, a project's own lint step). */
/** @public */
export { blend, colorsIn, contrastRatio, luminance, parseColor, type Rgba } from "./core/color.ts"
/** @public */
export { parseConfig } from "./config.ts"
/** @public */
export { DEFAULT_VIEWPORTS, detectFiles, detectPage, type DetectPageOptions, REFLOW_VIEWPORTS } from "./detect.ts"
/** @public */
export { effectiveSeverity, hasFailures, type LintOptions, lintSnapshot, lintSources, sortFindings } from "./lint.ts"
/** @public */
export { formatFindingsText, summarize } from "./report.ts"
/** @public */
export { RenderError, type RenderRequest, type RenderTarget, type Renderer } from "./render/renderer.ts"
/** @public */
export { createWebViewRenderer } from "./render/webview.ts"
export type { PageContext, PageHit, PageRule, Rule, SourceContext, SourceHit, SourceRule } from "./rule.ts"
/** @public */
export { ALL_RULES } from "./rules/index.ts"
/** @public */
export { collectPageSnapshot } from "./snapshot/collect.ts"
/** @public */
export { STYLE_PROPS } from "./snapshot/style-props.ts"
export type * from "./types.ts"
