// Modified for Codex from OMO v5.1.118, packages/ast-grep-mcp/src/tools/rewrite.ts. See NOTICE.md.
import { normalizeRecords } from "../normalize.mjs";
import { validateRewriteHints } from "../pattern-hints.mjs";
import { DEFAULT_MATCHES, DEFAULT_TIMEOUT_MS, MAX_MATCHES, MAX_TIMEOUT_MS, SgRunnerError, spawnSgRunner } from "../sg-runner.mjs";
const MAX_PATTERN_BYTES = 16 * 1024;
const MAX_REWRITE_BYTES = 64 * 1024;
const MAX_PATHS = 64;
const MAX_PATH_CHARS = 4096;
const MAX_GLOBS = 32;
const MAX_GLOB_CHARS = 1024;
const MAX_SELECTOR_CHARS = 128;
const MAX_WORKDIR_CHARS = 4096;
const MIN_TIMEOUT_MS = 1_000;
export const REWRITE_TOOL_NAME = "rewrite";
export const REWRITE_TOOL_DESCRIPTION = "Preview or apply an AST-aware rewrite. The pattern follows the same metavariable rules as `search`; the replacement may only reference metavariables captured by the pattern, and an empty replacement deletes the match. Dry-run is the default. Apply uses a JSON preview followed by a separate `--update-all` process because `sg` cannot safely combine JSON output and mutation. Truncated previews are never applied, and rewrite idempotency is not guaranteed.";
const APPLY_PREVIEW_WARNING = "Mutation counts are based on the preview pass; sg update-all does not return equivalent JSON.";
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
function codePointLength(value) {
    return [
        ...value
    ].length;
}
const KNOWN_KEYS = new Set([
    "pattern",
    "rewrite",
    "language",
    "paths",
    "workdir",
    "globs",
    "selector",
    "strictness",
    "apply",
    "maxMatches",
    "timeoutMs",
    "includeHidden",
    "followSymlinks",
    "force"
]);
function parseRewriteInput(input) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new Error("Input must be an object");
    }
    const obj = input;
    for (const key of Object.keys(obj)){
        if (!KNOWN_KEYS.has(key)) throw new Error(`Unknown property: ${key}`);
    }
    if (typeof obj.pattern !== "string" || obj.pattern.length === 0) throw new Error("pattern must be a non-empty string");
    if (Buffer.byteLength(obj.pattern, "utf8") > MAX_PATTERN_BYTES) throw new Error("pattern must be at most 16KiB");
    if (typeof obj.rewrite !== "string") throw new Error("rewrite must be a string");
    if (Buffer.byteLength(obj.rewrite, "utf8") > MAX_REWRITE_BYTES) throw new Error("rewrite must be at most 64KiB");
    if (typeof obj.language !== "string" || !LANGUAGES.includes(obj.language)) {
        throw new Error(`language must be one of: ${LANGUAGES.join(", ")}`);
    }
    if (!Array.isArray(obj.paths)) throw new Error("paths must be an array");
    if (obj.paths.length < 1 || obj.paths.length > MAX_PATHS) throw new Error(`paths must have 1-${MAX_PATHS} entries`);
    for (const path of obj.paths){
        if (typeof path !== "string" || path.length === 0) throw new Error("each path must be a non-empty string");
        if (codePointLength(path) > MAX_PATH_CHARS) {
            throw new Error(`each path must be at most ${MAX_PATH_CHARS} characters`);
        }
    }
    if (obj.workdir !== undefined) {
        if (typeof obj.workdir !== "string" || obj.workdir.length === 0) {
            throw new Error("workdir must be a non-empty string");
        }
        if (codePointLength(obj.workdir) > MAX_WORKDIR_CHARS) {
            throw new Error(`workdir must be at most ${MAX_WORKDIR_CHARS} characters`);
        }
    }
    if (obj.globs !== undefined) {
        if (!Array.isArray(obj.globs)) throw new Error("globs must be an array");
        if (obj.globs.length > MAX_GLOBS) throw new Error(`globs must have at most ${MAX_GLOBS} entries`);
        for (const glob of obj.globs){
            if (typeof glob !== "string" || glob.length === 0) throw new Error("each glob must be a non-empty string");
            if (codePointLength(glob) > MAX_GLOB_CHARS) {
                throw new Error(`each glob must be at most ${MAX_GLOB_CHARS} characters`);
            }
        }
    }
    if (obj.selector !== undefined) {
        if (typeof obj.selector !== "string" || obj.selector.length === 0) {
            throw new Error("selector must be a non-empty string");
        }
        if (codePointLength(obj.selector) > MAX_SELECTOR_CHARS) {
            throw new Error(`selector must be at most ${MAX_SELECTOR_CHARS} characters`);
        }
    }
    let strictness = "smart";
    if (obj.strictness !== undefined) {
        if (typeof obj.strictness !== "string" || !STRICTNESS.includes(obj.strictness)) {
            throw new Error(`strictness must be one of: ${STRICTNESS.join(", ")}`);
        }
        strictness = obj.strictness;
    }
    if (obj.apply !== undefined && typeof obj.apply !== "boolean") throw new Error("apply must be a boolean");
    let maxMatches = DEFAULT_MATCHES;
    if (obj.maxMatches !== undefined) {
        if (typeof obj.maxMatches !== "number" || !Number.isInteger(obj.maxMatches) || obj.maxMatches < 1 || obj.maxMatches > MAX_MATCHES) {
            throw new Error(`maxMatches must be an integer between 1 and ${MAX_MATCHES}`);
        }
        maxMatches = obj.maxMatches;
    }
    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (obj.timeoutMs !== undefined) {
        if (typeof obj.timeoutMs !== "number" || !Number.isInteger(obj.timeoutMs) || obj.timeoutMs < MIN_TIMEOUT_MS || obj.timeoutMs > MAX_TIMEOUT_MS) {
            throw new Error(`timeoutMs must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`);
        }
        timeoutMs = obj.timeoutMs;
    }
    for (const flag of [
        "includeHidden",
        "followSymlinks",
        "force"
    ]){
        if (obj[flag] !== undefined && typeof obj[flag] !== "boolean") throw new Error(`${flag} must be a boolean`);
    }
    return {
        pattern: obj.pattern,
        rewrite: obj.rewrite,
        language: obj.language,
        paths: obj.paths,
        workdir: obj.workdir,
        globs: obj.globs,
        selector: obj.selector,
        strictness,
        apply: obj.apply ?? false,
        maxMatches,
        timeoutMs,
        includeHidden: obj.includeHidden,
        followSymlinks: obj.followSymlinks,
        force: obj.force
    };
}
export const rewriteInputSchema = {
    parse (input) {
        return parseRewriteInput(input);
    }
};
function scopeArgs(input) {
    const args = [
        "--strictness",
        input.strictness
    ];
    if (input.selector) args.push("--selector", input.selector);
    if (input.globs) for (const glob of input.globs)args.push("--globs", glob);
    if (input.includeHidden) args.push("--no-ignore", "hidden");
    if (input.followSymlinks) args.push("--follow");
    return args;
}
function baseArgs(input) {
    return [
        "run",
        "-p",
        input.pattern,
        "-r",
        input.rewrite,
        "--lang",
        input.language
    ];
}
export function buildRewriteArgs(input) {
    return [
        ...baseArgs(input),
        "--json=stream",
        ...scopeArgs(input),
        ...input.paths
    ];
}
export function buildRewriteApplyArgs(input) {
    return [
        ...baseArgs(input),
        "--update-all",
        ...scopeArgs(input),
        ...input.paths
    ];
}
const RETRYABLE = new Set([
    "ABORTED",
    "OUTPUT_PARSE_FAILED",
    "REWRITE_STALE_PREVIEW",
    "TIMEOUT"
]);
const ERROR_NODE_RE = /Pattern contains an ERROR node/i;
function failure(code, message, phase, language, durationMs, details = {}) {
    return {
        schemaVersion: 1,
        ok: false,
        kind: "rewrite",
        error: {
            code,
            message,
            retryable: RETRYABLE.has(code),
            phase,
            language,
            details
        },
        durationMs
    };
}
function toRewriteMatches(records, workdir) {
    return normalizeRecords(records, workdir).map((match)=>({
            ...match,
            replacement: typeof match.replacement === "string" ? match.replacement : ""
        }));
}
function preflightCode(code) {
    switch(code){
        case "REWRITE_UNBOUND_METAVARIABLE":
            return "REWRITE_UNBOUND_METAVARIABLE";
        case "REWRITE_CARDINALITY_MISMATCH":
            return "REWRITE_METAVARIABLE_KIND_MISMATCH";
        case "LANGUAGE_UNSUPPORTED":
            return "UNSUPPORTED_LANGUAGE";
        case "PATTERN_HINT_REJECTED":
            return "PATTERN_HINT_REJECTED";
        default:
            return "INVALID_ARGUMENT";
    }
}
export async function executeRewrite(rawInput, sgPath, signal, hooks) {
    const startedAt = performance.now();
    const elapsed = ()=>Math.max(0, Math.round(performance.now() - startedAt));
    let input;
    try {
        input = parseRewriteInput(rawInput);
    } catch (error) {
        return failure("INVALID_ARGUMENT", error instanceof Error ? error.message : String(error), "preflight", typeof rawInput?.language === "string" ? rawInput.language : "unknown", elapsed());
    }
    const workdir = input.workdir ?? process.cwd();
    const validation = validateRewriteHints(input.pattern, input.rewrite, input.language, {
        force: input.force,
        paths: input.paths,
        limit: input.maxMatches
    });
    if (validation.rejected) {
        const blocking = validation.hints.find((hint)=>hint.severity === "always-reject" || hint.severity === "reject");
        return failure(preflightCode(validation.code), blocking?.message ?? "Rewrite preflight rejected the request.", "preflight", input.language, elapsed(), {
            hints: validation.hints.map((hint)=>hint.message)
        });
    }
    const warnings = validation.hints.map((hint)=>hint.message);
    let preview;
    try {
        preview = await spawnSgRunner({
            sgPath,
            args: buildRewriteArgs(input),
            workdir,
            maxMatches: input.maxMatches,
            timeoutMs: input.timeoutMs,
            signal
        });
    } catch (error) {
        if (error instanceof SgRunnerError) {
            return failure(error.code, error.message, "preview", input.language, error.durationMs, {
                stderr: error.stderr
            });
        }
        return failure("SG_FAILED", error instanceof Error ? error.message : String(error), "preview", input.language, elapsed());
    }
    if (ERROR_NODE_RE.test(preview.stderr)) {
        return failure("PATTERN_PARSE_FAILED", "ast-grep reported an ERROR node while parsing the pattern; the query failed rather than finding nothing.", "preview", input.language, elapsed(), {
            stderr: preview.stderr
        });
    }
    const matches = toRewriteMatches(preview.records, workdir);
    const truncation = {
        truncated: preview.truncated,
        reason: preview.reason,
        maxMatches: input.maxMatches,
        maxPayloadBytes: preview.maxPayloadBytes,
        salvagedRecords: preview.salvagedRecords
    };
    const counts = {
        plannedMatches: matches.length,
        plannedFiles: new Set(matches.map((match)=>match.path)).size
    };
    const dryRun = (secondPassExitCode, extraWarnings = [])=>({
            schemaVersion: 1,
            ok: true,
            kind: "rewrite",
            workdir,
            applied: false,
            matches,
            counts,
            truncation,
            application: {
                requested: input.apply,
                performed: false,
                countsArePreviewBased: true,
                idempotencyChecked: false,
                secondPassExitCode
            },
            warnings: [
                ...warnings,
                ...extraWarnings
            ],
            durationMs: elapsed()
        });
    if (!input.apply) return dryRun(null);
    if (truncation.truncated) {
        return failure("PREVIEW_TRUNCATED", `Preview exceeded maxMatches=${input.maxMatches} or was only partially salvaged; a truncated preview is never applied. Narrow paths or globs, then retry.`, "preview", input.language, elapsed(), {
            stderr: preview.stderr
        });
    }
    if (matches.length === 0) {
        return dryRun(null, [
            "Nothing to apply: the preview found no matches."
        ]);
    }
    await hooks?.onPreviewComplete?.();
    const remainingBudgetMs = input.timeoutMs - elapsed();
    if (remainingBudgetMs <= 0) {
        return failure("TIMEOUT", "The tool deadline expired before the mutation pass could start; nothing was modified.", "apply", input.language, elapsed(), {
            stderr: preview.stderr
        });
    }
    let applyExitCode;
    let applyStderr = "";
    try {
        const applied = await spawnSgRunner({
            sgPath,
            args: buildRewriteApplyArgs({
                ...input,
                paths: checkedPaths(hooks, matches),
                globs: undefined
            }),
            workdir,
            maxMatches: input.maxMatches,
            timeoutMs: remainingBudgetMs,
            signal
        });
        applyExitCode = applied.exitCode;
        applyStderr = applied.stderr;
    } catch (error) {
        if (error instanceof SgRunnerError) {
            return failure(error.code, error.message, "apply", input.language, elapsed(), {
                stderr: error.stderr
            });
        }
        return failure("SG_FAILED", error instanceof Error ? error.message : String(error), "apply", input.language, elapsed());
    }
    if (applyExitCode === 1) {
        return failure("REWRITE_STALE_PREVIEW", "The preview found matches but the mutation pass found none; the files or search scope changed between passes. Re-run the preview before applying.", "apply", input.language, elapsed(), {
            stderr: applyStderr
        });
    }
    return {
        schemaVersion: 1,
        ok: true,
        kind: "rewrite",
        workdir,
        applied: true,
        matches,
        counts,
        truncation,
        application: {
            requested: true,
            performed: true,
            countsArePreviewBased: true,
            idempotencyChecked: false,
            secondPassExitCode: applyExitCode
        },
        warnings: [
            ...warnings,
            APPLY_PREVIEW_WARNING
        ],
        durationMs: elapsed()
    };
}
function checkedPaths(hooks, matches) {
    if (!hooks?.applyPaths) throw new Error("Missing workspace binding");
    return hooks.applyPaths(matches);
}
