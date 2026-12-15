// OMO v5.1.118, task/skill-invocation-tracker.ts. Adapted for Codex, see NOTICE.md.
const OWN_WORDS_PLAN_REQUEST_PATTERNS = [
    /\b(?:make|write|create|draw|draft|build)\s+(?:me\s+)?(?:a|an|the)?\s*(?:work|implementation|action)?\s*plan\b/i,
    /\bplan\b[^.!?\n]{0,40}\bbefore\s+(?:you\s+)?(?:cod(?:e|ing)|implement|start|work)/i,
    /\bbefore\s+(?:you\s+)?(?:cod(?:e|ing)|implement|start)\b[^.!?\n]{0,40}\bplan\b/i,
    /\bplan\s+(?:it|this|that|the\s+work)\s+(?:out\s+)?first\b/i,
    /계획(?:서)?(?:부터|을|를|\s)*\s*(?:먼저\s*)?(?:세워|세우|짜|작성해|수립해)/,
    /(?:먼저|우선)\s*계획(?:서)?(?:을|를)?\s*(?:세워|세우|짜|작성해|수립해)/
];
export function isOwnWordsPlanRequest(text) {
    return OWN_WORDS_PLAN_REQUEST_PATTERNS.some((pattern)=>pattern.test(text));
}
