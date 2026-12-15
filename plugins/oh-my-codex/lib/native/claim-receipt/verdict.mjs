// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/claim-receipt/verdict.ts (see NOTICE.md).
export const VERDICT_ENTRY_TYPE = "omo-claim-receipt:verdict";
export const NUDGE_MESSAGE_TYPE = "omo-claim-receipt:nudge";
export const GATE_FLAGS_TAG = "claim-receipt-flags";
const REASON_TEXT = {
    "no-check": "no check ran before this claim",
    "last-check-failed": "the latest matching check before this claim failed",
    "stale-after-edit": "code was edited after the last passing check"
};
const quote = (sentence)=>JSON.stringify(sentence.length > 200 ? `${sentence.slice(0, 197)}...` : sentence);
function describe(verdict) {
    const reason = verdict.reason === undefined ? "unsupported" : REASON_TEXT[verdict.reason];
    const check = verdict.receipt === undefined ? "" : ` (check entry ${verdict.receipt.entryId}, ${verdict.receipt.kind} ${verdict.receipt.outcome})`;
    const edit = verdict.invalidatedBy === undefined ? "" : ` (edit entry ${verdict.invalidatedBy.entryId}${verdict.invalidatedBy.paths.length > 0 ? `: ${verdict.invalidatedBy.paths.join(", ")}` : ""})`;
    return `- ${quote(verdict.claim.sentence)}: ${reason}${check}${edit}`;
}
export function nudgeText(flagged) {
    return [
        "<claim-receipt>",
        "Your last answer states results that no check result in this session supports:",
        ...flagged.map(describe),
        "Run the check and report its actual result, or say plainly that it was not verified. This is advisory and is shown once per user message.",
        "</claim-receipt>"
    ].join("\n");
}
export function gateFlagsBlock(flagged) {
    return [
        `<${GATE_FLAGS_TAG}>`,
        "The parent session made these success claims without a supporting check result (claim-receipt). Treat each as unverified and reproduce it from the artifacts:",
        ...flagged.map(describe),
        `</${GATE_FLAGS_TAG}>`
    ].join("\n");
}
