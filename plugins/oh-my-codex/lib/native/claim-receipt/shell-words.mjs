// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/claim-receipt/shell-words.ts (see NOTICE.md).
const HEREDOC = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;
const QUOTED = /(?<!<<-?\s*)(?:'[^']*'|"(?:\\.|[^"\\])*")/g;
const SEPARATORS = new Set([
    "\n",
    ";",
    "|",
    "&",
    "(",
    ")",
    "`"
]);
function withoutComment(line) {
    let quote = null;
    for(let index = 0; index < line.length; index += 1){
        const char = line[index];
        if (quote !== null) {
            if (char === quote) quote = null;
        } else if (char === "'" || char === '"') quote = char;
        else if (char === "#" && (index === 0 || /\s/.test(line[index - 1]))) return line.slice(0, index);
    }
    return line;
}
function stripHeredocBodies(input) {
    const kept = [];
    let terminator = null;
    for (const line of input.split("\n")){
        if (terminator !== null) {
            if (line.trim() === terminator) terminator = null;
            continue;
        }
        kept.push(withoutComment(line));
        terminator = HEREDOC.exec(withoutComment(line).replace(QUOTED, ""))?.[2] ?? null;
    }
    return kept.join("\n");
}
export function shellSegments(input) {
    const line = stripHeredocBodies(input);
    const segments = [];
    let argv = [];
    let word = "";
    let inWord = false;
    let quote = null;
    const endWord = ()=>{
        if (inWord) argv.push(word);
        word = "";
        inWord = false;
    };
    const endSegment = ()=>{
        endWord();
        if (argv.length > 0) segments.push(argv);
        argv = [];
    };
    for(let index = 0; index < line.length; index += 1){
        const char = line[index];
        if (quote !== null) {
            if (char === quote) quote = null;
            else word += char;
            continue;
        }
        if (char === "'" || char === '"') {
            quote = char;
            inWord = true;
            continue;
        }
        if (char === "\\" && index + 1 < line.length) {
            word += line[index + 1];
            inWord = true;
            index += 1;
            continue;
        }
        if (char === "$" && line[index + 1] === "(") continue;
        if (SEPARATORS.has(char)) {
            endSegment();
            continue;
        }
        if (char === " " || char === "\t") {
            endWord();
            continue;
        }
        word += char;
        inWord = true;
    }
    endSegment();
    return segments;
}
