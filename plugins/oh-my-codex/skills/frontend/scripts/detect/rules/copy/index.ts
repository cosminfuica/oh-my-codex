import type { PageRule } from "../../rule.ts"
import { aphoristicCadence } from "./aphoristic-cadence.ts"
import { brokenImage } from "./broken-image.ts"
import { emDashOveruse } from "./em-dash-overuse.ts"
import { marketingBuzzword } from "./marketing-buzzword.ts"
import { numberedSectionLabels } from "./numbered-section-labels.ts"
import { repeatedContainerText } from "./repeated-container-text.ts"
import { scriptError } from "./script-error.ts"
import { skippedHeading } from "./skipped-heading.ts"
import { theaterSlopPhrase } from "./theater-slop-phrase.ts"

export const COPY_RULES: readonly PageRule[] = [
  emDashOveruse,
  marketingBuzzword,
  aphoristicCadence,
  theaterSlopPhrase,
  numberedSectionLabels,
  repeatedContainerText,
  skippedHeading,
  brokenImage,
  scriptError,
]
