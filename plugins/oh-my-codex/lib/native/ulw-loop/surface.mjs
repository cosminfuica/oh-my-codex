// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
export const REVIEWER_ROLES_BY_SURFACE = {
    lazycodex: {
        codeReview: "lazycodex-code-reviewer",
        manualQa: "lazycodex-qa-executor",
        gateReview: "lazycodex-gate-reviewer"
    },
    "omo-senpi": {
        codeReview: "omo-native-code-reviewer",
        manualQa: "omo-native-qa-executor",
        gateReview: "omo-native-gate-reviewer"
    }
};
export const LEGACY_REVIEWER_AGENT_ALIASES = {
    "omo-senpi-code-reviewer": REVIEWER_ROLES_BY_SURFACE["omo-senpi"].codeReview,
    "omo-senpi-qa-executor": REVIEWER_ROLES_BY_SURFACE["omo-senpi"].manualQa,
    "omo-senpi-gate-reviewer": REVIEWER_ROLES_BY_SURFACE["omo-senpi"].gateReview
};
export function canonicalReviewerAgentName(reviewer) {
    return LEGACY_REVIEWER_AGENT_ALIASES[reviewer] ?? reviewer;
}
const CANONICAL_GATE_REVIEW_NAMES = Object.values(REVIEWER_ROLES_BY_SURFACE).map((roles)=>roles.gateReview);
export const GATE_REVIEWER_AGENT_NAMES = new Set([
    ...CANONICAL_GATE_REVIEW_NAMES,
    ...Object.entries(LEGACY_REVIEWER_AGENT_ALIASES).filter(([, canonical])=>CANONICAL_GATE_REVIEW_NAMES.includes(canonical)).map(([legacy])=>legacy)
]);
export const REQUIRED_GATE_SECTIONS_BY_SURFACE = {
    lazycodex: [
        "manualQa",
        "gateReview",
        "iteration",
        "criteriaCoverage"
    ],
    "omo-senpi": [
        "manualQa",
        "gateReview",
        "iteration",
        "criteriaCoverage"
    ]
};
export const OPTIONAL_GATE_SECTIONS_BY_SURFACE = {
    lazycodex: [
        "codeReview"
    ],
    "omo-senpi": []
};
export const GATE_SECTION_BY_ACCEPTOR = {
    lazycodex: {
        codeReview: [
            REVIEWER_ROLES_BY_SURFACE.lazycodex.codeReview,
            "main-session"
        ],
        manualQa: [
            REVIEWER_ROLES_BY_SURFACE.lazycodex.manualQa,
            "main-session"
        ],
        gateReview: [
            REVIEWER_ROLES_BY_SURFACE.lazycodex.gateReview,
            "category:deep",
            "category:deep-high",
            "category:deep-low",
            "category:unspecified-high",
            "category:unspecified-low",
            "main-session"
        ]
    },
    "omo-senpi": {
        manualQa: [
            "main-session"
        ],
        gateReview: [
            "category:deep",
            "category:deep-high",
            "category:deep-low",
            "category:unspecified-high",
            "category:unspecified-low"
        ]
    }
};
export function reviewerRolesFor(surface) {
    return REVIEWER_ROLES_BY_SURFACE[surface];
}
export function resolveToolkitSurface() {
    return "omo-senpi";
}
