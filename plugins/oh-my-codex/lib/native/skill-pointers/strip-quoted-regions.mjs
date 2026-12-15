// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/skill-pointers/strip-quoted-regions.ts (see NOTICE.md).
const INJECTED_BLOCK = /<(omo-[a-z0-9-]+-(?:pointer|mode)|ultrawork-mode|omo-ultrawork-reminder)>[\s\S]*?<\/\1>/gi;
const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const RELAY_HEADER = /^\s*(?:\[(?:[A-Z][A-Z0-9_-]{2,}|[\w.:@#-]+(?: via [\w.:@#-]+)* -> [\w.:@#-]+[^\]\n]{0,160})\]|[A-Z][\w.-]{0,30} \([^()\s]{1,40}\)(?:, | to )[\w.-]{1,40}:)/;
const BLOCK_QUOTE_LINE = /^ {0,3}>[^\n]*/gm;
const DOUBLE_QUOTED = /"[^"\n]*"|\u201C[^\u201D\n]*\u201D/g;
const SINGLE_QUOTED = /(?<![\w'])'[^'\n]{1,200}'(?![\w])|\u2018[^\u2019\n]{1,200}\u2019/g;
const URL_SPAN = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi;
const NEGATED_INVOCATION = /\b(?:do\s+not|don['\u2019]t|dont|never)\s+(?:load|use|run|invoke|start|trigger|arm|enable)\b[^.;:!?\n]*?(?=[.;:!?\n]|\s(?:but|then|instead|however)\b|\s[\u2014\u2013-]\s|$)/gi;
const PROHIBITED_ITEM = String.raw`(?:mass[-\s]?)?(?:ultrawork|ulw)(?:[-_](?:loop|plan|research|execute|mass))?\b`;
const PROHIBITED_KEYWORD = new RegExp(String.raw`\b(?:avoid(?:ing)?|skip(?:ping)?|without|no|never|do\s+not|don['\u2019]t|dont)\s+(?:(?:using|use\s+of|the)\s+)?` + String.raw`${PROHIBITED_ITEM}(?:(?:\s*,\s*${PROHIBITED_ITEM})*\s*,?\s*(?:or|and|nor|\/)\s*${PROHIBITED_ITEM})?`, "gi");
export const NOT_AFTER_IDENTIFIER = String.raw`(?<![A-Za-z0-9][-_.]|[/\\])`;
export const NOT_BEFORE_PATH = String.raw`(?![-_.]?[A-Za-z0-9]*[/\\])`;
const SEGMENT_END = String.raw`(?![-_.]?[A-Za-z0-9])`;
export const NOT_INTO_IDENTIFIER = String.raw`(?![-_](?!(?:loop|plan|research|execute|mass)${SEGMENT_END})[A-Za-z0-9]|\.[A-Za-z0-9])`;
function mask(region) {
    return region.replace(/[^\r\n]/g, "\0");
}
export function stripQuotedSpans(text) {
    if (RELAY_HEADER.test(text)) return mask(text);
    let visible = text.replace(INJECTED_BLOCK, mask);
    const fenceStart = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/gm;
    while(true){
        const opening = fenceStart.exec(visible);
        if (opening === null) break;
        const fence = opening[1];
        const fenceEnd = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*\\r?$`, "gm");
        fenceEnd.lastIndex = fenceStart.lastIndex;
        const closing = fenceEnd.exec(visible);
        const end = closing === null ? visible.length : fenceEnd.lastIndex;
        visible = visible.slice(0, opening.index) + mask(visible.slice(opening.index, end)) + visible.slice(end);
        fenceStart.lastIndex = end;
    }
    return visible.replace(INLINE_CODE, mask).replace(BLOCK_QUOTE_LINE, mask).replace(DOUBLE_QUOTED, mask).replace(SINGLE_QUOTED, mask).replace(URL_SPAN, mask);
}
export function maskNegatedInvocations(text) {
    return text.replace(NEGATED_INVOCATION, mask).replace(PROHIBITED_KEYWORD, mask);
}
export function stripQuotedRegions(text) {
    return maskNegatedInvocations(stripQuotedSpans(text));
}
