// Modified for Codex from oh-my-openagent v5.1.118, omo-senpi/src/components/claim-receipt/invocations.ts (see NOTICE.md).
import { shellSegments } from "./shell-words.mjs";
const NO_CHECK_SCRIPT = {
    hasCheckScript: false
};
const MAX_DEPTH = 3;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SLOT_WRAPPERS = /(?:^|\/)(?:heavy-slot|early-static-slot|launch-detached)\.sh$/;
const SHELLS = new Set([
    "bash",
    "sh",
    "zsh"
]);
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
const PASSTHROUGH = new Set([
    "env",
    "time",
    "nohup",
    "command",
    "exec",
    "sudo"
]);
const WRAPPER_VALUE_FLAGS = {
    env: new Set([
        "-u",
        "-C",
        "-P"
    ]),
    sudo: new Set([
        "-u",
        "-g",
        "-h",
        "-p",
        "-c",
        "-C",
        "-D",
        "-r",
        "-R",
        "-t",
        "-U",
        "-T"
    ]),
    time: new Set([
        "-f",
        "-o"
    ])
};
const PYTHON_RUNNERS = new Set([
    "uv",
    "poetry",
    "pdm",
    "pipx",
    "hatch",
    "rye"
]);
const PYTHONS = /^python(?:3(?:\.\d+)?)?$/;
const TASK_RUNNERS = new Set([
    "make",
    "just",
    "task"
]);
const QA_SCRIPT = /(?:^|\/)scripts\/qa\//;
const RUNNERS = new Set([
    "bun",
    "npm",
    "pnpm",
    "yarn"
]);
const PACKAGE_EXEC = new Set([
    "bunx",
    "npx",
    "pnpx"
]);
const LOOKUP_TOOLS = new Set([
    "rg",
    "grep",
    "egrep",
    "cat",
    "head",
    "tail",
    "ls",
    "find",
    "fd",
    "sg",
    "ast-grep"
]);
const SSH_VALUE_FLAGS = new Set("BbcDEeFIiJLlmOoPpQRSWw".split(""));
const CI_API_PATH = /check-runs|check-suites|\/status(?:es)?\b/;
const basename = (path)=>path.slice(path.lastIndexOf("/") + 1);
function skipFlags(argv, from, valueFlags) {
    let index = from;
    while(index < argv.length && argv[index].startsWith("-"))index += valueFlags?.has(argv[index]) ? 2 : 1;
    return argv.slice(index);
}
function skipTimeout(argv) {
    let index = 1;
    while(index < argv.length && argv[index].startsWith("-")){
        const flag = argv[index];
        index += flag === "-k" || flag === "-s" || flag === "--kill-after" || flag === "--signal" ? 2 : 1;
    }
    return argv.slice(index + 1);
}
function sshRemoteCommand(argv) {
    let index = 1;
    while(index < argv.length && argv[index].startsWith("-")){
        const flag = argv[index];
        index += flag.length === 2 && SSH_VALUE_FLAGS.has(flag.slice(1)) ? 2 : 1;
    }
    const remote = argv.slice(argv[index + 1] === "--" ? index + 2 : index + 1);
    return remote.length === 0 ? undefined : remote.join(" ");
}
function scriptKind(script) {
    if (/^test(?::|$)/.test(script)) return "test";
    if (/^(?:typecheck|type-check)(?::|$)/.test(script)) return "typecheck";
    if (/^lint(?::|$)/.test(script)) return "lint";
    if (/^build(?::|$)/.test(script)) return "build";
    return undefined;
}
const scriptKinds = (scripts)=>scripts.flatMap((script)=>{
        const kind = scriptKind(script);
        return kind ? [
            kind
        ] : [];
    });
function githubKinds(rest) {
    const [first = "", second = ""] = rest;
    if (first === "pr" && second === "checks") return [
        "test"
    ];
    if (first === "pr" && second === "view" && rest.some((arg)=>arg.includes("statusCheckRollup"))) return [
        "test"
    ];
    if (first === "run" && (second === "view" || second === "watch")) return [
        "test"
    ];
    if (first === "api" && rest.some((arg)=>CI_API_PATH.test(arg))) return [
        "test"
    ];
    return [];
}
function toolKinds(exe, rest, project) {
    if (exe === "node" && rest.includes("--test")) return ["test"];
    if (exe === "node" && rest.includes("--check")) return ["lint"];
    const [first = "", second = ""] = rest;
    if ((exe === "bun" || exe === "node" || exe === "tsx") && rest.some((arg)=>QA_SCRIPT.test(arg))) return [
        "run"
    ];
    if (TASK_RUNNERS.has(exe)) return scriptKinds(skipFlags(rest, 0)).slice(0, 1);
    if (exe === "vitest" || exe === "jest" || exe === "pytest") return [
        "test"
    ];
    if (exe === "playwright" && first === "test") return [
        "test"
    ];
    if (exe === "tsc" || exe === "tsgo" || exe === "mypy" || exe === "pyright") return [
        "typecheck"
    ];
    if (exe === "eslint" || exe === "oxlint" || exe === "ruff") return [
        "lint"
    ];
    if (exe === "biome" && [
        "check",
        "lint",
        "ci"
    ].includes(first)) return [
        "lint"
    ];
    if (exe === "cargo") {
        if (first === "test") return [
            "test"
        ];
        if (first === "check") return [
            "typecheck"
        ];
        if (first === "clippy") return [
            "lint"
        ];
        if (first === "build") return [
            "build"
        ];
    }
    if (exe === "go" && (first === "test" || first === "build")) return [
        first === "test" ? "test" : "build"
    ];
    if (exe === "deno" && first === "test") return [
        "test"
    ];
    if ((exe === "vite" || exe === "next") && first === "build") return [
        "build"
    ];
    if (exe === "gh") return githubKinds(rest);
    if (exe === "vp") {
        if (first === "test") return [
            "test"
        ];
        if (first === "check") return [
            "typecheck",
            "lint"
        ];
        if (first === "lint") return [
            "lint"
        ];
        if (first === "run") return scriptKinds(rest.slice(1));
    }
    if (RUNNERS.has(exe)) {
        if (exe === "bun" && first === "test") return [
            "test"
        ];
        if (exe === "bun" && first === "check") return rest.includes("--no-script") || !project.hasCheckScript ? [
            "typecheck"
        ] : scriptKinds([
            first
        ]);
        if (exe === "bun" && first === "build") return [
            "build"
        ];
        if (first === "run") return scriptKinds([
            second
        ]);
        if (exe !== "bun" && first === "test") return [
            "test"
        ];
    }
    if (LOOKUP_TOOLS.has(exe)) return [
        "lookup"
    ];
    if (exe === "git" && (first === "grep" || first === "show")) return [
        "lookup"
    ];
    return [];
}
function wrappedKinds(exe, rest, depth, project) {
    if (exe === "env" && rest.includes("-S")) {
        const split = rest.indexOf("-S");
        return depth >= MAX_DEPTH ? [] : invokedKinds(rest.slice(split + 1).join(" "), project, depth + 1);
    }
    if (PASSTHROUGH.has(exe)) return argvKinds(skipFlags(rest, 1, WRAPPER_VALUE_FLAGS[exe]), depth, project);
    if (PYTHON_RUNNERS.has(exe) && rest[1] === "run") return argvKinds(skipFlags(rest, 2), depth, project);
    if (PYTHONS.test(exe)) {
        const module = rest.indexOf("-m");
        if (module !== -1) return argvKinds(rest.slice(module + 1), depth, project);
        return rest.some((arg)=>QA_SCRIPT.test(arg)) ? [
            "run"
        ] : [];
    }
    if (exe === "timeout") return argvKinds(skipTimeout(rest), depth, project);
    if (exe === "nice") return argvKinds(rest[1] === "-n" ? rest.slice(3) : rest.slice(1), depth, project);
    if (SLOT_WRAPPERS.test(rest[0])) {
        const separator = rest.indexOf("--");
        return separator === -1 ? [] : argvKinds(rest.slice(separator + 1), depth, project);
    }
    if (exe === "ssh") {
        const remote = sshRemoteCommand(rest);
        return remote === undefined || depth >= MAX_DEPTH ? [] : invokedKinds(remote, project, depth + 1);
    }
    if (SHELLS.has(exe)) {
        const flagIndex = rest.findIndex((arg, index)=>index > 0 && /^-[a-z]*c$/.test(arg));
        if (flagIndex === -1) return skipFlags(rest, 1).slice(0, 1).some((arg)=>QA_SCRIPT.test(arg)) ? [
            "run"
        ] : [];
        const script = rest[flagIndex + 1];
        return script === undefined || depth >= MAX_DEPTH ? [] : invokedKinds(script, project, depth + 1);
    }
    if (PACKAGE_EXEC.has(exe)) return argvKinds(rest.slice(1).filter((arg)=>!arg.startsWith("-")), depth, project);
    if (exe === "bun" && rest[1] === "x") return argvKinds(rest.slice(2), depth, project);
    if (exe === "pnpm" && rest[1] === "exec") return argvKinds(rest.slice(2), depth, project);
    return undefined;
}
function argvKinds(argv, depth, project) {
    let rest = argv;
    while(rest.length > 0 && (ASSIGNMENT.test(rest[0]) || SHELL_KEYWORDS.has(rest[0])))rest = rest.slice(1);
    if (rest.length === 0) return [];
    if (QA_SCRIPT.test(rest[0])) return [
        "run"
    ];
    const exe = basename(rest[0]);
    return wrappedKinds(exe, rest, depth, project) ?? toolKinds(exe, rest.slice(1), project);
}
export function invokedKinds(line, project = NO_CHECK_SCRIPT, depth = 0) {
    const kinds = [];
    for (const argv of shellSegments(line))for (const kind of argvKinds(argv, depth, project))if (!kinds.includes(kind)) kinds.push(kind);
    return kinds;
}
