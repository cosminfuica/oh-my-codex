import type { Rule } from "../../rule.ts"
import { hardOffsetShadow } from "./hard-offset-shadow.ts"
import { sideTab } from "./side-tab.ts"
import { borderAccentOnRounded } from "./border-accent-on-rounded.ts"
import { gptThinBorderWideShadow } from "./gpt-thin-border-wide-shadow.ts"
import { repeatingStripesGradient } from "./repeating-stripes-gradient.ts"
import { codexGridBackground } from "./codex-grid-background.ts"
import { organicClipPath } from "./organic-clip-path.ts"
import { buriedRaster } from "./buried-raster.ts"
import { shapeAssembledIllustration } from "./shape-assembled-illustration.ts"
import { iconTileStack } from "./icon-tile-stack.ts"
import { heroEyebrowChip } from "./hero-eyebrow-chip.ts"
import { kickerAboveHeading } from "./kicker-above-heading.ts"
import { designSystemRadius } from "./design-system-radius.ts"
import { marquee } from "./marquee.ts"
import { pulsingDot } from "./pulsing-dot.ts"
import { blinkingCursor } from "./blinking-cursor.ts"
import { bounceEasing } from "./bounce-easing.ts"

export const DECORATION_RULES: readonly Rule[] = [
  hardOffsetShadow,
  sideTab,
  borderAccentOnRounded,
  gptThinBorderWideShadow,
  repeatingStripesGradient,
  codexGridBackground,
  organicClipPath,
  buriedRaster,
  shapeAssembledIllustration,
  iconTileStack,
  heroEyebrowChip,
  kickerAboveHeading,
  designSystemRadius,
  marquee,
  pulsingDot,
  blinkingCursor,
  bounceEasing,
]
