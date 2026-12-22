import type { Rule } from "../../rule.ts"
import { bodyTextViewportEdge } from "./body-text-viewport-edge.ts"
import { clippedOverflowContainer } from "./clipped-overflow-container.ts"
import { contentHiddenAtRest } from "./content-hidden-at-rest.ts"
import { crampedPadding } from "./cramped-padding.ts"
import { edgeFlushCards } from "./edge-flush-cards.ts"
import { firstViewportColumnOverflow } from "./first-viewport-column-overflow.ts"
import { headingRhythm } from "./heading-rhythm.ts"
import { hoverLayoutShift } from "./hover-layout-shift.ts"
import { monotonousSpacing } from "./monotonous-spacing.ts"
import { nestedCards } from "./nested-cards.ts"
import { straggler } from "./straggler.ts"
import { textOcclusion } from "./text-occlusion.ts"
import { textOverflow } from "./text-overflow.ts"
import { unbalancedHeading } from "./unbalanced-heading.ts"
import { viewportReflow } from "./viewport-reflow.ts"

export const LAYOUT_RULES: readonly Rule[] = [
  nestedCards,
  monotonousSpacing,
  edgeFlushCards,
  textOcclusion,
  firstViewportColumnOverflow,
  crampedPadding,
  bodyTextViewportEdge,
  textOverflow,
  clippedOverflowContainer,
  headingRhythm,
  hoverLayoutShift,
  straggler,
  unbalancedHeading,
  contentHiddenAtRest,
  viewportReflow,
]
