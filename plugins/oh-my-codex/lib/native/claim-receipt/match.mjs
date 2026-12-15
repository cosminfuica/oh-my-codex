// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/claim-receipt/match.ts (see NOTICE.md).
const ANY_CHECK = new Set([
    "test",
    "typecheck",
    "lint",
    "build",
    "run",
    "lsp"
]);
const SUPPORTED_BY = {
    test: new Set([
        "test"
    ]),
    typecheck: new Set([
        "typecheck",
        "lsp"
    ]),
    lint: new Set([
        "lint"
    ]),
    build: new Set([
        "build"
    ]),
    run: new Set([
        "run",
        "test",
        "build"
    ]),
    exists: new Set([
        ...ANY_CHECK,
        "lookup"
    ]),
    done: ANY_CHECK
};
const NEEDS_A_CODE_EDIT = new Set([
    "done",
    "run"
]);
const receiptOf = (check)=>({
        entryId: check.entryId,
        kind: check.kind,
        outcome: check.outcome
    });
const latest = (items)=>items.reduce((best, item)=>best === undefined || item.at >= best.at ? item : best, undefined);
function judge(claim, checks, edits) {
    if (claim.admitted) return {
        claim,
        status: "admitted"
    };
    if (NEEDS_A_CODE_EDIT.has(claim.kind) && !edits.some((edit)=>edit.relevant)) return {
        claim,
        status: "unknown"
    };
    const supporting = SUPPORTED_BY[claim.kind];
    const candidates = checks.filter((check)=>supporting.has(check.kind));
    if (claim.kind === "exists") return judgeExists(claim, candidates, checks.length);
    const last = latest(candidates);
    if (last === undefined) {
        const ranAnyCheck = checks.some((check)=>check.kind !== "lookup");
        if (claim.reported || ranAnyCheck) return {
            claim,
            status: "unknown"
        };
        return {
            claim,
            status: "unsupported",
            reason: "no-check"
        };
    }
    const decisive = latest(candidates.filter((check)=>check.outcome !== "unknown"));
    const quotesLaterRun = claim.reported && last.outcome === "unknown";
    if (decisive?.outcome === "failed" && !quotesLaterRun) return {
        claim,
        status: "unsupported",
        reason: "last-check-failed",
        receipt: receiptOf(decisive)
    };
    if (last.outcome === "unknown") return {
        claim,
        status: "unknown",
        receipt: receiptOf(last)
    };
    const stale = latest(edits.filter((edit)=>edit.relevant && edit.at > last.at));
    if (stale !== undefined) {
        return {
            claim,
            status: "unsupported",
            reason: "stale-after-edit",
            receipt: receiptOf(last),
            invalidatedBy: {
                entryId: stale.entryId,
                paths: stale.paths
            }
        };
    }
    return {
        claim,
        status: "supported",
        receipt: receiptOf(last)
    };
}
function judgeExists(claim, candidates, checkCount) {
    const proof = latest(candidates.filter((check)=>check.outcome === "passed"));
    if (proof !== undefined) return {
        claim,
        status: "supported",
        receipt: receiptOf(proof)
    };
    if (claim.reported || checkCount > 0) return {
        claim,
        status: "unknown"
    };
    return {
        claim,
        status: "unsupported",
        reason: "no-check"
    };
}
export function matchClaims(timeline, claims, answerAt) {
    const checks = timeline.checks.filter((check)=>check.at < answerAt);
    const edits = timeline.edits.filter((edit)=>edit.at < answerAt);
    return claims.map((claim)=>judge(claim, checks, edits));
}
export const isFlagged = (verdict)=>verdict.status === "unsupported";
