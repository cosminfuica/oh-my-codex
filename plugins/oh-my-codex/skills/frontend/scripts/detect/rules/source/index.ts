import type { SourceRule } from "../../rule.ts"
import { aiColorPalette } from "./ai-color-palette.ts"
import { aphoristicCadence } from "./aphoristic-cadence.ts"
import { borderAccentOnRounded } from "./border-accent-on-rounded.ts"
import { bounceEasing } from "./bounce-easing.ts"
import { brokenImage } from "./broken-image.ts"
import { codexGridBackground } from "./codex-grid-background.ts"
import { darkGlow } from "./dark-glow.ts"
import { emDashOveruse } from "./em-dash-overuse.ts"
import { gradientText } from "./gradient-text.ts"
import { grayOnColor } from "./gray-on-color.ts"
import { hoverLayoutShift } from "./hover-layout-shift.ts"
import { marketingBuzzword } from "./marketing-buzzword.ts"
import { marquee } from "./marquee.ts"
import { monotonousSpacing } from "./monotonous-spacing.ts"
import { overusedFont } from "./overused-font.ts"
import { radialHalo } from "./radial-halo.ts"
import { sideTab } from "./side-tab.ts"

export const SOURCE_RULES: readonly SourceRule[] = [
  sideTab,
  borderAccentOnRounded,
  overusedFont,
  gradientText,
  grayOnColor,
  hoverLayoutShift,
  aiColorPalette,
  bounceEasing,
  brokenImage,
  codexGridBackground,
  monotonousSpacing,
  emDashOveruse,
  marketingBuzzword,
  aphoristicCadence,
  darkGlow,
  radialHalo,
  marquee,
]
