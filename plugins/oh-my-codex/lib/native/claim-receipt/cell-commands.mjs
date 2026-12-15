// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/claim-receipt/cell-commands.ts (see NOTICE.md).
import { invokedKinds } from "./invocations.mjs";
const STRING_LITERAL = /"""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;
const LIST_OF_STRINGS = /\[\s*(?:"""|'''|[`'"])[^\[\]]*\]/g;
const QUOTES = /^(?:"""|'''|[`'"])|(?:"""|'''|[`'"])$/g;
const LITERAL_PREFIX = /^(?:f|r|rf|fr|b)?$/i;
const INTERPOLATION = /\$\{[^}]*\}|\{[A-Za-z_][\w.]*\}/g;
const CONTEXT_WINDOW = 80;
const RUNNER = String.raw`(?:sh|sh\d+|shr|shm|sh_\w+|run|run_\w+|\w+_run|exec|execa|execSync|exec_\w+|\w+_exec|spawn|spawnSync|system|popen|Popen|check_output|check_call|call|shell|bash|zsh|ssh|rsh|rd|q|s|\$)`;
const COMMAND_CONTEXT = new RegExp([
    String.raw`(?:^|[^\w$])${RUNNER}\s*\(\s*(?:\[\s*)?[A-Za-z]{0,2}$`,
    String.raw`(?:^|[^\w])(?:\$|sh|run|exec)\s*$`,
    String.raw`\b(?:commands?|cmds?|scripts?|shell|jobs?|steps?|s)\s*[:=]\s*(?:\[\s*)?[A-Za-z]{0,2}$`,
    String.raw`\bfor\s*\(?\s*(?:const|let|var)?\s*\w+\s+(?:in|of)\s*$`
].join("|"));
const NESTED_PAIR = /(?:\[|\],)\s*$/;
const before = (code, at)=>code.slice(Math.max(0, at - CONTEXT_WINDOW), at);
const isCommand = (code, at)=>COMMAND_CONTEXT.test(before(code, at));
const isCommandList = (code, at)=>isCommand(code, at) || NESTED_PAIR.test(before(code, at));
const unquote = (literal)=>literal.replace(QUOTES, "").replace(INTERPOLATION, "X");
const shellQuote = (word)=>`'${word.replaceAll("'", `'\\''`)}'`;
const checkKinds = (line, project)=>invokedKinds(line, project).filter((kind)=>kind !== "lookup");
function listWords(list) {
    const words = [];
    for (const element of list.slice(1, -1).split(",")){
        const trimmed = element.trim();
        if (trimmed === "") continue;
        const literal = trimmed.match(STRING_LITERAL)?.[0];
        const isLiteral = literal !== undefined && trimmed.endsWith(literal) && LITERAL_PREFIX.test(trimmed.slice(0, -literal.length));
        words.push(isLiteral ? unquote(literal) : "X");
    }
    return words;
}
function listLines(list, nestedPair) {
    const words = listWords(list);
    const [first = "", second = ""] = words;
    if (/\s/.test(first)) return words;
    const argv = words.map(shellQuote).join(" ");
    return nestedPair && words.length === 2 && /^[\w:.-]+$/.test(first) && /\s/.test(second) ? [
        argv,
        second
    ] : [
        argv
    ];
}
export function cellCommandLines(code) {
    const found = [];
    const inLists = [];
    for (const match of code.matchAll(LIST_OF_STRINGS)){
        inLists.push([
            match.index,
            match.index + match[0].length
        ]);
        if (isCommandList(code, match.index)) found.push({
            at: match.index,
            lines: listLines(match[0], NESTED_PAIR.test(before(code, match.index)))
        });
    }
    for (const match of code.matchAll(STRING_LITERAL)){
        if (inLists.some(([start, end])=>match.index >= start && match.index < end)) continue;
        if (isCommand(code, match.index)) found.push({
            at: match.index,
            lines: [
                unquote(match[0])
            ]
        });
    }
    return found;
}
export function cellInvokedKinds(code, project) {
    const kinds = [];
    let offset = -1;
    for (const { at, lines } of cellCommandLines(code)){
        const more = lines.flatMap((line)=>checkKinds(line, project));
        if (more.length === 0) continue;
        if (offset === -1 || at < offset) offset = at;
        for (const kind of more)if (!kinds.includes(kind)) kinds.push(kind);
    }
    return {
        kinds,
        offset
    };
}
