import type { Rule } from "../../rule.ts"
import { allCapsBody } from "./all-caps-body.ts"
import { designSystemFont } from "./design-system-font.ts"
import { designSystemFontSize } from "./design-system-font-size.ts"
import { extremeNegativeTracking } from "./extreme-negative-tracking.ts"
import { flatTypeHierarchy } from "./flat-type-hierarchy.ts"
import { italicSerifDisplay } from "./italic-serif-display.ts"
import { justifiedText } from "./justified-text.ts"
import { lineLength } from "./line-length.ts"
import { oversizedH1 } from "./oversized-h1.ts"
import { overusedFont } from "./overused-font.ts"
import { tightLeading } from "./tight-leading.ts"
import { tinyText } from "./tiny-text.ts"
import { undersizedUiText } from "./undersized-ui-text.ts"
import { wideTracking } from "./wide-tracking.ts"

export const TYPOGRAPHY_RULES: readonly Rule[] = [
  overusedFont,
  flatTypeHierarchy,
  italicSerifDisplay,
  oversizedH1,
  extremeNegativeTracking,
  tinyText,
  undersizedUiText,
  allCapsBody,
  wideTracking,
  tightLeading,
  justifiedText,
  lineLength,
  designSystemFont,
  designSystemFontSize,
]
