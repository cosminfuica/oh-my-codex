// Modified for Codex from OMO v5.1.118, packages/ast-grep-mcp/src/tools/search.ts. See NOTICE.md.
import { DEFAULT_MATCHES, MAX_MATCHES, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, SgRunnerError, spawnSgRunner } from "../sg-runner.mjs";
import { normalizeRecords } from "../normalize.mjs";
import { validatePatternHints } from "../pattern-hints.mjs";
const MAX_PATTERN_BYTES = 16 * 1024;
const MAX_GLOBS = 32;
const MAX_PATHS = 64;
const MIN_TIMEOUT_MS = 1000;
const MAX_PATH_LEN = 4096;
const MAX_GLOB_LEN = 1024;
const MAX_SELECTOR_LEN = 128;
const MAX_WORKDIR_LEN = 4096;
export const SEARCH_TOOL_NAME = "search";
export const SEARCH_TOOL_DESCRIPTION = "Search code structurally with ast-grep. The pattern is code, not regex, and must parse as one AST node in the required language; use narrow paths. `$NAME` and `$_` match one whole node, while `$$$NAME` and `$$$` match zero-or-more nodes. Names are uppercase, `$$NAME` is invalid, partial-token captures do not work, and a repeated metavariable must match identical code. Wrap non-standalone syntax and use `selector` when needed. Parse warnings mean the query failed, not that the code is absent.";
const LANGUAGES = [
    "bash",
    "c",
    "cpp",
    "csharp",
    "css",
    "elixir",
    "go",
    "haskell",
    "html",
    "java",
    "javascript",
    "json",
    "kotlin",
    "lua",
    "nix",
    "php",
    "python",
    "ruby",
    "rust",
    "scala",
    "solidity",
    "swift",
    "typescript",
    "tsx",
    "yaml"
];
const STRICTNESS = [
    "cst",
    "smart",
    "ast",
    "relaxed",
    "signature"
];
function codePoints(value) {
    let count = 0;
    for (const _ of value)count++;
    return count;
}
export const searchInputSchema = {
    parse (input) {
        const result = parseSearchInput(input);
        if (!result.ok) throw new Error(result.error);
        return result.value;
    }
};
function parseSearchInput(input) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return {
            ok: false,
            error: "Input must be an object"
        };
    }
    const obj = input;
    if (typeof obj.pattern !== "string") return {
        ok: false,
        error: "pattern must be a string"
    };
    if (obj.pattern.length === 0) return {
        ok: false,
        error: "pattern must be at least 1 character"
    };
    if (Buffer.byteLength(obj.pattern, "utf8") > MAX_PATTERN_BYTES) {
        return {
            ok: false,
            error: "pattern must be at most 16384 bytes"
        };
    }
    if (typeof obj.language !== "string" || !LANGUAGES.includes(obj.language)) {
        return {
            ok: false,
            error: `language must be one of: ${LANGUAGES.join(", ")}`
        };
    }
    if (!Array.isArray(obj.paths)) return {
        ok: false,
        error: "paths must be an array"
    };
    if (obj.paths.length < 1 || obj.paths.length > MAX_PATHS) {
        return {
            ok: false,
            error: `paths must have 1-${MAX_PATHS} entries`
        };
    }
    for (const p of obj.paths){
        if (typeof p !== "string" || p.length === 0) return {
            ok: false,
            error: "each path must be a non-empty string"
        };
        if (codePoints(p) > MAX_PATH_LEN) return {
            ok: false,
            error: `each path must be at most ${MAX_PATH_LEN} characters`
        };
    }
    if (obj.workdir !== undefined) {
        if (typeof obj.workdir !== "string") return {
            ok: false,
            error: "workdir must be a string"
        };
        if (obj.workdir.length === 0) return {
            ok: false,
            error: "workdir must be at least 1 character"
        };
        if (codePoints(obj.workdir) > MAX_WORKDIR_LEN) return {
            ok: false,
            error: `workdir must be at most ${MAX_WORKDIR_LEN} characters`
        };
    }
    if (obj.globs !== undefined) {
        if (!Array.isArray(obj.globs)) return {
            ok: false,
            error: "globs must be an array"
        };
        if (obj.globs.length > MAX_GLOBS) return {
            ok: false,
            error: `globs must have at most ${MAX_GLOBS} entries`
        };
        for (const g of obj.globs){
            if (typeof g !== "string" || g.length === 0) return {
                ok: false,
                error: "each glob must be a non-empty string"
            };
            if (codePoints(g) > MAX_GLOB_LEN) return {
                ok: false,
                error: `each glob must be at most ${MAX_GLOB_LEN} characters`
            };
        }
    }
    if (obj.selector !== undefined) {
        if (typeof obj.selector !== "string") return {
            ok: false,
            error: "selector must be a string"
        };
        if (obj.selector.length === 0) return {
            ok: false,
            error: "selector must be at least 1 character"
        };
        if (codePoints(obj.selector) > MAX_SELECTOR_LEN) return {
            ok: false,
            error: `selector must be at most ${MAX_SELECTOR_LEN} characters`
        };
    }
    let strictness = "smart";
    if (obj.strictness !== undefined) {
        if (typeof obj.strictness !== "string" || !STRICTNESS.includes(obj.strictness)) {
            return {
                ok: false,
                error: `strictness must be one of: ${STRICTNESS.join(", ")}`
            };
        }
        strictness = obj.strictness;
    }
    let maxMatches = DEFAULT_MATCHES;
    if (obj.maxMatches !== undefined) {
        if (typeof obj.maxMatches !== "number" || !Number.isInteger(obj.maxMatches) || obj.maxMatches < 1 || obj.maxMatches > MAX_MATCHES) {
            return {
                ok: false,
                error: `maxMatches must be an integer between 1 and ${MAX_MATCHES}`
            };
        }
        maxMatches = obj.maxMatches;
    }
    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (obj.timeoutMs !== undefined) {
        if (typeof obj.timeoutMs !== "number" || !Number.isInteger(obj.timeoutMs) || obj.timeoutMs < MIN_TIMEOUT_MS || obj.timeoutMs > MAX_TIMEOUT_MS) {
            return {
                ok: false,
                error: `timeoutMs must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`
            };
        }
        timeoutMs = obj.timeoutMs;
    }
    if (obj.includeHidden !== undefined && typeof obj.includeHidden !== "boolean") {
        return {
            ok: false,
            error: "includeHidden must be a boolean"
        };
    }
    if (obj.followSymlinks !== undefined && typeof obj.followSymlinks !== "boolean") {
        return {
            ok: false,
            error: "followSymlinks must be a boolean"
        };
    }
    if (obj.force !== undefined && typeof obj.force !== "boolean") {
        return {
            ok: false,
            error: "force must be a boolean"
        };
    }
    const known = new Set([
        "pattern",
        "language",
        "paths",
        "workdir",
        "globs",
        "selector",
        "strictness",
        "maxMatches",
        "timeoutMs",
        "includeHidden",
        "followSymlinks",
        "force"
    ]);
    for (const key of Object.keys(obj)){
        if (!known.has(key)) return {
            ok: false,
            error: `Unknown property: ${key}`
        };
    }
    return {
        ok: true,
        value: {
            pattern: obj.pattern,
            language: obj.language,
            paths: obj.paths,
            workdir: obj.workdir,
            globs: obj.globs,
            selector: obj.selector,
            strictness,
            maxMatches,
            timeoutMs,
            includeHidden: obj.includeHidden,
            followSymlinks: obj.followSymlinks,
            force: obj.force
        }
    };
}
export function buildSearchArgs(input) {
    const args = [
        "run",
        "-p",
        input.pattern,
        "--lang",
        input.language,
        "--json=stream"
    ];
    args.push("--strictness", input.strictness ?? "smart");
    if (input.selector) args.push("--selector", input.selector);
    if (input.globs) for (const glob of input.globs)args.push("--globs", glob);
    if (input.includeHidden) args.push("--no-ignore", "hidden");
    if (input.followSymlinks) args.push("--follow");
    args.push(...input.paths);
    return args;
}
const RETRYABLE_CODES = new Set([
    "TIMEOUT",
    "ABORTED",
    "OUTPUT_PARSE_FAILED",
    "REWRITE_STALE_PREVIEW"
]);
const ERROR_NODE_RE = /Pattern contains an ERROR node/i;
function detectPatternParseFailure(stderr) {
    return ERROR_NODE_RE.test(stderr);
}
function makeError(code, message, language, phase, stderr, hint, durationMs) {
    return {
        schemaVersion: 1,
        ok: false,
        error: {
            code,
            message,
            retryable: RETRYABLE_CODES.has(code),
            phase,
            language,
            details: {
                stderr,
                hint
            }
        }
    };
}
const LIMIT_WARNING = "Result limit reached; narrow paths or globs.";
export async function executeSearch(input, sgPath, signal) {
    const startedAt = performance.now();
    const workdir = input.workdir ?? process.cwd();
    const maxMatches = input.maxMatches ?? DEFAULT_MATCHES;
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const validation = validatePatternHints(input.pattern, input.language, {
        force: input.force,
        paths: input.paths,
        limit: maxMatches
    });
    if (validation.rejected) {
        const rejectHint = validation.hints.find((h)=>h.severity === "always-reject" || h.severity === "reject");
        return makeError(validation.code ?? "INVALID_ARGUMENT", rejectHint?.message ?? "Pattern validation failed", input.language, "preflight", "", validation.hints.map((h)=>h.message).join("; "), Math.round(performance.now() - startedAt));
    }
    const args = buildSearchArgs(input);
    let runnerResult;
    try {
        runnerResult = await spawnSgRunner({
            sgPath,
            args,
            workdir,
            maxMatches,
            timeoutMs,
            signal
        });
    } catch (error) {
        if (error instanceof SgRunnerError) {
            return makeError(error.code, error.message, input.language, "search", error.stderr, "", error.durationMs);
        }
        return makeError("SG_FAILED", error instanceof Error ? error.message : String(error), input.language, "search", "", "", Math.round(performance.now() - startedAt));
    }
    if (detectPatternParseFailure(runnerResult.stderr)) {
        return makeError("PATTERN_PARSE_FAILED", "Pattern did not parse as one " + input.language + " AST node.", input.language, "search", runnerResult.stderr, "Use a complete function, call, declaration, or wrapped context.", runnerResult.durationMs);
    }
    const warnings = validation.hints.map((h)=>h.message);
    const matches = normalizeRecords(runnerResult.records, workdir);
    const fileSet = new Set(matches.map((m)=>m.path));
    const returnedFiles = fileSet.size;
    const truncated = runnerResult.truncated;
    const reason = runnerResult.reason;
    const totalMatches = truncated ? null : matches.length;
    const totalFiles = truncated ? null : returnedFiles;
    if (truncated) {
        warnings.push(LIMIT_WARNING);
    }
    return {
        schemaVersion: 1,
        ok: true,
        kind: "search",
        workdir,
        matches,
        counts: {
            returnedMatches: matches.length,
            returnedFiles,
            totalMatches,
            totalFiles,
            atLeastMatches: runnerResult.atLeastMatches
        },
        truncation: {
            truncated,
            reason,
            maxMatches,
            maxPayloadBytes: runnerResult.maxPayloadBytes,
            salvagedRecords: runnerResult.salvagedRecords
        },
        warnings,
        durationMs: runnerResult.durationMs
    };
}
