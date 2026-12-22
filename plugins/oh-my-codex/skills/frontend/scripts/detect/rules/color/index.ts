import type { PageRule } from "../../rule.ts"
import { aiColorPalette } from "./ai-color-palette.ts"
import { creamPalette } from "./cream-palette.ts"
import { darkGlow } from "./dark-glow.ts"
import { designSystemColor } from "./design-system-color.ts"
import { gradientText } from "./gradient-text.ts"
import { grayOnColor } from "./gray-on-color.ts"
import { lowContrast } from "./low-contrast.ts"
import { radialHalo } from "./radial-halo.ts"
import { radialSpotlightGlow } from "./radial-spotlight-glow.ts"

export const COLOR_RULES: readonly PageRule[] = [
  lowContrast,
  grayOnColor,
  aiColorPalette,
  creamPalette,
  gradientText,
  darkGlow,
  radialHalo,
  radialSpotlightGlow,
  designSystemColor,
]
