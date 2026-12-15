// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/github-cli-reminder/detect.ts (see NOTICE.md).
import { cellCommandLines } from "../claim-receipt/cell-commands.mjs";
import { shellSegments } from "../claim-receipt/shell-words.mjs";
const SHELL_TOOLS = new Set([
    "bash",
    "powershell"
]);
const MAX_DEPTH = 3;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_KEYWORDS = new Set([
    "do",
    "then",
    "else",
    "elif",
    "if",
    "while",
    "until",
    "!",
    "{",
    "}"
]);
const WRAPPERS = new Set([
    "env",
    "time",
    "nohup",
    "command",
    "exec",
    "sudo",
    "nice",
    "timeout"
]);
const SHELLS = new Set([
    "bash",
    "sh",
    "zsh"
]);
const GITHUB_SKILL_PATH = /(?:^|[\\/])skills[\\/]github[\\/]/;
const basename = (path)=>path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
function skipWrapper(exe, argv) {
    let rest = argv.slice(1);
    while(rest.length > 0 && rest[0].startsWith("-"))rest = rest.slice(1);
    return exe === "timeout" ? rest.slice(1) : rest;
}
function argvRunsGh(argv, depth) {
    let rest = argv;
    while(rest.length > 0){
        const word = rest[0];
        if (ASSIGNMENT.test(word) || SHELL_KEYWORDS.has(word)) {
            rest = rest.slice(1);
            continue;
        }
        const exe = basename(word);
        if (WRAPPERS.has(exe)) {
            rest = skipWrapper(exe, rest);
            continue;
        }
        if (SHELLS.has(exe)) {
            const flagIndex = rest.findIndex((arg, index)=>index > 0 && /^-[a-z]*c$/.test(arg));
            const script = flagIndex === -1 ? undefined : rest[flagIndex + 1];
            return script !== undefined && depth < MAX_DEPTH && lineRunsGh(script, depth + 1);
        }
        return exe === "gh" || exe === "gh.exe";
    }
    return false;
}
export function lineRunsGh(line, depth = 0) {
    if (GITHUB_SKILL_PATH.test(line)) return false;
    return shellSegments(line).some((argv)=>argvRunsGh(argv, depth));
}
export function toolCallRunsGh(toolName, input) {
    if (SHELL_TOOLS.has(toolName)) return typeof input["command"] === "string" && lineRunsGh(input["command"]);
    if (toolName === "eval" && typeof input["code"] === "string") return cellCommandLines(input["code"]).some(({ lines })=>lines.some((line)=>lineRunsGh(line)));
    return false;
}
