// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/question-gates/gate-rule.ts (see NOTICE.md).
export const PINNED_GATE_HEADERS = [
    "Approval",
    "Authorize",
    "승인",
    "권한"
];
const GATE_HEADERS = new Set([
    ...PINNED_GATE_HEADERS.map((header)=>header.toLowerCase()),
    "authorise"
]);
const GATE_LABEL = /^(?:approve|authori[sz]e)(?![a-z])/i;
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function trimmedString(value) {
    return typeof value === "string" ? value.trim() : undefined;
}
function optionLabels(question) {
    const options = question["options"];
    if (!Array.isArray(options)) return [];
    return options.flatMap((option)=>{
        const label = typeof option === 'string' ? option.trim() : isRecord(option) ? trimmedString(option["label"]) : undefined;
        return label === undefined ? [] : [
            label
        ];
    });
}
export function matchGate(input) {
    if (!isRecord(input)) return undefined;
    const questions = input["questions"];
    if (!Array.isArray(questions)) return undefined;
    const records = questions.filter(isRecord);
    for (const question of records){
        const header = trimmedString(question["header"]);
        if (header !== undefined && GATE_HEADERS.has(header.toLowerCase())) return {
            rule: "header",
            header
        };
    }
    for (const question of records){
        if (optionLabels(question).some((label)=>GATE_LABEL.test(label))) {
            return {
                rule: "label",
                header: trimmedString(question["header"])
            };
        }
    }
    return undefined;
}
