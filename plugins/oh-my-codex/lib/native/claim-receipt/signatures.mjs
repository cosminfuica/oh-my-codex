// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/claim-receipt/signatures.ts (see NOTICE.md).
const FAIL_SIGNATURES = [
    /^\s*(?:ℹ|#)\s+fail\s+[1-9]\d*\s*$/m,
    /(?<![0-9])[1-9]\d*\s+fail(?:ed|ures?)?\b(?![=:])/i,
    /\bfail(?:ed|ures?)?=(?:[1-9]|\[[^\]\s])/i,
    /^\(fail\)/m,
    /\bFAIL\b/,
    /\berror TS\d+/,
    /AssertionError/,
    /^\s*error(?:\[[^\]]*\])?:/im,
    /\b[A-Z_]*EXIT[=:]\s*[1-9]\d*\b/,
    /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*[1-9]\d*\b/i,
    /\bTests?:?\s+[1-9]\d* failed/,
    /\bTest Files\s+[1-9]\d* failed/,
    /"exitCode":\s*[1-9]/,
    /\bFound [1-9]\d* errors?\b/,
    /Files with errors:\s*[1-9]/,
    /\tfail\t/
];
const UNSETTLED_SIGNATURES = [
    /\t(?:pending|queued|in_progress)\t/
];
const PASS_SIGNATURES = [
    /^\s*(?:ℹ|#)\s+fail\s+0\s*$/m,
    /(?<![0-9])0\s+fail(?:ed|ures?)?\b/i,
    /\bfail(?:ed|ures?)?=(?:0\b|\[\])/i,
    /(?<![0-9])[1-9]\d*\s+pass(?:ed)?\b/i,
    /\bTests?:?\s+\d+ passed/,
    /\bTest Files\s+\d+ passed/,
    /"exitCode":\s*0\b/,
    /\bAll tests passed\b/i,
    /\b[A-Z_]*EXIT[=:]\s*0\b/,
    /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*0\b/i,
    /\bFound 0 errors\b/,
    /\bNo diagnostics found\b/,
    /Files with errors:\s*0\b/,
    /\bNo fixes applied\b/,
    /\tpass\t/
];
const HARNESS_REFUSAL = /\bTool \S+ not found\b|\bpermission denied by\b|\b(?:was|were) denied\b|\bblocked by (?:policy|the user|a hook)\b|\brequires approval\b|\b(?:aborted|cancelled) by the user\b/i;
export function judgeStructured(errored, text) {
    if (!errored) return judgeOutput(text);
    return HARNESS_REFUSAL.test(text) ? "unknown" : "failed";
}
export function judgeOutput(text) {
    if (FAIL_SIGNATURES.some((pattern)=>pattern.test(text))) return "failed";
    if (UNSETTLED_SIGNATURES.some((pattern)=>pattern.test(text))) return "unknown";
    if (PASS_SIGNATURES.some((pattern)=>pattern.test(text))) return "passed";
    return "unknown";
}
const NON_CODE_PATH = /(?:^|\/)(?:\.oh-my-codex|omo-runs|tmp|evidence|notepads?)\/|^\/(?:private\/)?tmp\/|\.(?:md|txt|log|jsonl|csv)$/i;
export function isRelevantPath(path) {
    return !NON_CODE_PATH.test(path);
}
