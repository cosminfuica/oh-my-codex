// Shared OMO loop SDK v5.1.132. Adapted for Node ESM. See licenses/ulw-loop.txt.
// Keep the gate identity stable for old ledger readers and toolkit callers.
export const CODEX_LEDGER_SURFACE = "omo-senpi"
export function resolveToolkitSurface(surface = "codex") {
  return surface === CODEX_LEDGER_SURFACE ? "codex" : surface
}
export const REVIEWER_ROLES_BY_SURFACE = {
  lazycodex: {
    codeReview: "lazycodex-code-reviewer",
    manualQa: "lazycodex-qa-executor",
    gateReview: "lazycodex-gate-reviewer",
  },
  codex: {
    codeReview: "omo-native-code-reviewer",
    manualQa: "omo-native-qa-executor",
    gateReview: "omo-native-gate-reviewer",
  },
}
export const LEGACY_REVIEWER_AGENT_ALIASES = {
  "omo-senpi-code-reviewer": REVIEWER_ROLES_BY_SURFACE.codex.codeReview,
  "omo-senpi-qa-executor": REVIEWER_ROLES_BY_SURFACE.codex.manualQa,
  "omo-senpi-gate-reviewer": REVIEWER_ROLES_BY_SURFACE.codex.gateReview,
}
export function canonicalReviewerAgentName(reviewer) {
  return LEGACY_REVIEWER_AGENT_ALIASES[reviewer] ?? reviewer
}
const CANONICAL_GATE_REVIEW_NAMES = Object.values(REVIEWER_ROLES_BY_SURFACE).map((roles) => roles.gateReview)
export const GATE_REVIEWER_AGENT_NAMES = new Set([
  ...CANONICAL_GATE_REVIEW_NAMES,
  ...Object.entries(LEGACY_REVIEWER_AGENT_ALIASES)
    .filter(([, canonical]) => CANONICAL_GATE_REVIEW_NAMES.includes(canonical))
    .map(([legacy]) => legacy),
])
export const REQUIRED_GATE_SECTIONS = ["manualQa", "gateReview", "iteration", "criteriaCoverage"]
const gateReviewCategories = [
  "category:deep",
  "category:deep-high",
  "category:deep-low",
  "category:unspecified-high",
  "category:unspecified-low",
]
export const GATE_SECTION_BY_ACCEPTOR = {
  lazycodex: {
    codeReview: [REVIEWER_ROLES_BY_SURFACE.lazycodex.codeReview, "main-session"],
    manualQa: [REVIEWER_ROLES_BY_SURFACE.lazycodex.manualQa, "main-session"],
    gateReview: [REVIEWER_ROLES_BY_SURFACE.lazycodex.gateReview, ...gateReviewCategories, "main-session"],
  },
  codex: {
    manualQa: ["main-session"],
    gateReview: gateReviewCategories,
  },
}
export function reviewerRolesFor(surface) {
  return REVIEWER_ROLES_BY_SURFACE[resolveToolkitSurface(surface)]
}
