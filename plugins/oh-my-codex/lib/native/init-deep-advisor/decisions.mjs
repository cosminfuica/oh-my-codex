// OMO v5.1.118, init-deep-advisor/{coverage,drift}.ts. Adapted for Codex, see NOTICE.md.
import {
  MISSING_COVERAGE_RATIO_THRESHOLD,
  CHURN_LOC_RATIO_THRESHOLD,
  COMMIT_DISTANCE_THRESHOLD,
  DAYS_SINCE_THRESHOLD,
  TOUCHED_RATIO_THRESHOLD,
} from "./constants.mjs"
export function shouldProposeInit(missingRatio, rootHasAgentsMd) {
  if (missingRatio === null) return false
  return missingRatio >= MISSING_COVERAGE_RATIO_THRESHOLD
}

export function shouldProposeRefresh(drift, currentHead, lastProposedHead, cooldownUntil) {
  if (currentHead === lastProposedHead) return false
  if (Date.now() < cooldownUntil) return false
  if (drift.kind === "stale") return true
  return (
    (drift.commitsSince >= COMMIT_DISTANCE_THRESHOLD && drift.touchedRatio >= TOUCHED_RATIO_THRESHOLD) ||
    drift.churnLocRatio >= CHURN_LOC_RATIO_THRESHOLD ||
    drift.daysSince >= DAYS_SINCE_THRESHOLD
  )
}
