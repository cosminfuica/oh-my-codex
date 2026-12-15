// Modified for Codex from OMO v5.1.118, packages/ast-grep-mcp/src/tools/scan.ts. See NOTICE.md.
import { normalizeRecords } from "../normalize.mjs";
import { DEFAULT_MATCHES, DEFAULT_TIMEOUT_MS, MAX_MATCHES, MAX_TIMEOUT_MS, SgRunnerError, spawnSgRunner } from "../sg-runner.mjs";
const MAX_PATHS = 64;
const MAX_GLOBS = 32;
const MIN_TIMEOUT_MS = 1_000;
const MAX_PATH_LENGTH = 4_096;
const MAX_GLOB_LENGTH = 1_024;
const MAX_INLINE_RULE_BYTES = 64 * 1_024;
export const SCAN_TOOL_NAME = "scan";
export const SCAN_TOOL_DESCRIPTION = "Scan files with exactly one explicit ast-grep YAML rule source. Provide either ruleFile or inlineRules; ambient sgconfig.yml discovery is never used. Dry-run is the default. Apply uses a bounded JSON preview followed by a separate plain --update-all pass, and truncated previews are never applied.";
function codePointLength(value) {
    return [
        ...value
    ].length;
}
const KNOWN_KEYS = new Set([
    "ruleFile",
    "inlineRules",
    "paths",
    "workdir",
    "globs",
    "maxMatches",
    "timeoutMs",
    "includeHidden",
    "followSymlinks",
    "includeMetadata",
    "apply"
]);
function parseScanInput(input) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new Error("Input must be an object");
    }
    const obj = input;
    for (const key of Object.keys(obj)){
        if (!KNOWN_KEYS.has(key)) throw new Error(`Unknown property: ${key}`);
    }
    const hasRuleFile = obj.ruleFile !== undefined;
    const hasInlineRules = obj.inlineRules !== undefined;
    if (hasRuleFile === hasInlineRules) {
        throw new Error("Exactly one of ruleFile or inlineRules must be provided");
    }
    if (hasRuleFile && (typeof obj.ruleFile !== "string" || obj.ruleFile.length === 0)) {
        throw new Error("ruleFile must be a non-empty string");
    }
    if (typeof obj.ruleFile === "string" && codePointLength(obj.ruleFile) > MAX_PATH_LENGTH) {
        throw new Error(`ruleFile must be at most ${MAX_PATH_LENGTH} characters`);
    }
    if (hasInlineRules && (typeof obj.inlineRules !== "string" || obj.inlineRules.length === 0)) {
        throw new Error("inlineRules must be a non-empty string");
    }
    if (typeof obj.inlineRules === "string" && Buffer.byteLength(obj.inlineRules, "utf8") > MAX_INLINE_RULE_BYTES) {
        throw new Error("inlineRules must be at most 64KiB");
    }
    if (!Array.isArray(obj.paths)) throw new Error("paths must be an array");
    if (obj.paths.length < 1 || obj.paths.length > MAX_PATHS) {
        throw new Error(`paths must have 1-${MAX_PATHS} entries`);
    }
    for (const path of obj.paths){
        if (typeof path !== "string" || path.length === 0) throw new Error("each path must be a non-empty string");
        if (codePointLength(path) > MAX_PATH_LENGTH) throw new Error(`each path must be at most ${MAX_PATH_LENGTH} characters`);
    }
    if (obj.workdir !== undefined && (typeof obj.workdir !== "string" || obj.workdir.length === 0)) {
        throw new Error("workdir must be a non-empty string");
    }
    if (typeof obj.workdir === "string" && codePointLength(obj.workdir) > MAX_PATH_LENGTH) {
        throw new Error(`workdir must be at most ${MAX_PATH_LENGTH} characters`);
    }
    if (obj.globs !== undefined) {
        if (!Array.isArray(obj.globs)) throw new Error("globs must be an array");
        if (obj.globs.length > MAX_GLOBS) throw new Error(`globs must have at most ${MAX_GLOBS} entries`);
        for (const glob of obj.globs){
            if (typeof glob !== "string" || glob.length === 0) throw new Error("each glob must be a non-empty string");
            if (codePointLength(glob) > MAX_GLOB_LENGTH) throw new Error(`each glob must be at most ${MAX_GLOB_LENGTH} characters`);
        }
    }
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
        "includeMetadata",
        "apply"
    ]){
        if (obj[flag] !== undefined && typeof obj[flag] !== "boolean") throw new Error(`${flag} must be a boolean`);
    }
    return {
        ruleFile: obj.ruleFile,
        inlineRules: obj.inlineRules,
        paths: obj.paths,
        workdir: obj.workdir,
        globs: obj.globs,
        maxMatches,
        timeoutMs,
        includeHidden: obj.includeHidden,
        followSymlinks: obj.followSymlinks,
        includeMetadata: obj.includeMetadata ?? false,
        apply: obj.apply ?? false
    };
}
export const scanInputSchema = {
    parse (input) {
        return parseScanInput(input);
    }
};
function sourceArgs(input) {
    return input.ruleFile !== undefined ? [
        "--rule",
        input.ruleFile
    ] : [
        "--inline-rules",
        input.inlineRules
    ];
}
function scopeArgs(input) {
    const args = [];
    if (input.globs) for (const glob of input.globs)args.push("--globs", glob);
    if (input.includeHidden) args.push("--no-ignore", "hidden");
    if (input.followSymlinks) args.push("--follow");
    return args;
}
export function buildScanArgs(input) {
    return [
        "scan",
        ...sourceArgs(input),
        ...input.includeMetadata ? [
            "--include-metadata"
        ] : [],
        "--json=stream",
        ...scopeArgs(input),
        ...input.paths
    ];
}
export function buildScanApplyArgs(input) {
    return [
        "scan",
        ...sourceArgs(input),
        "--update-all",
        ...scopeArgs(input),
        ...input.paths
    ];
}
const RETRYABLE = new Set([
    "ABORTED",
    "OUTPUT_PARSE_FAILED",
    "TIMEOUT"
]);
const RULE_PARSE_RE = /Cannot parse rule|not a valid ast-grep rule|Fail to parse yaml as RuleConfig/i;
const DEPRECATION_WARNING_RE = /^warning:.*\bsg\b.*deprecated/im;
const APPLY_PREVIEW_WARNING = "Mutation counts are based on the preview pass; sg scan --update-all does not return equivalent JSON.";
function failure(code, message, phase, durationMs, details = {}) {
    return {
        schemaVersion: 1,
        ok: false,
        kind: "scan",
        error: {
            code,
            message,
            retryable: RETRYABLE.has(code),
            phase,
            details
        },
        durationMs
    };
}
function runnerFailure(error, phase) {
    if (RULE_PARSE_RE.test(error.stderr)) {
        return failure("RULE_PARSE_FAILED", "ast-grep could not parse the explicit YAML rule source.", phase, error.durationMs, {
            stderr: error.stderr
        });
    }
    return failure(error.code, error.message, phase, error.durationMs, {
        stderr: error.stderr
    });
}
function toScanMatches(records, workdir) {
    return normalizeRecords(records, workdir).map((normalized)=>{
        const raw = normalized;
        const rule = {
            ruleId: typeof raw.ruleId === "string" ? raw.ruleId : "",
            ...typeof raw.severity === "string" ? {
                severity: raw.severity
            } : {},
            ...typeof raw.note === "string" ? {
                note: raw.note
            } : {},
            ...typeof raw.message === "string" ? {
                message: raw.message
            } : {},
            labels: Array.isArray(raw.labels) ? raw.labels : [],
            ...raw.metadata !== undefined ? {
                metadata: raw.metadata
            } : {}
        };
        const match = {
            ...raw
        };
        delete match.ruleId;
        delete match.severity;
        delete match.note;
        delete match.message;
        delete match.labels;
        delete match.metadata;
        return {
            ...match,
            replacement: typeof raw.replacement === "string" ? raw.replacement : "",
            rule
        };
    });
}
export async function executeScan(rawInput, sgPath, signal, hooks) {
    const startedAt = performance.now();
    const elapsed = ()=>Math.max(0, Math.round(performance.now() - startedAt));
    let input;
    try {
        input = parseScanInput(rawInput);
    } catch (error) {
        return failure("INVALID_ARGUMENT", error instanceof Error ? error.message : String(error), "preflight", elapsed());
    }
    const workdir = input.workdir ?? process.cwd();
    let preview;
    try {
        preview = await spawnSgRunner({
            sgPath,
            args: buildScanArgs(input),
            workdir,
            maxMatches: input.maxMatches,
            timeoutMs: input.timeoutMs,
            signal
        });
    } catch (error) {
        if (error instanceof SgRunnerError) return runnerFailure(error, "preview");
        return failure("SG_FAILED", error instanceof Error ? error.message : String(error), "preview", elapsed());
    }
    const matches = toScanMatches(preview.records, workdir);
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
    const warnings = DEPRECATION_WARNING_RE.test(preview.stderr) ? [
        preview.stderr.trim()
    ] : [];
    const dryRun = (extraWarnings = [])=>({
            schemaVersion: 1,
            ok: true,
            kind: "scan",
            workdir,
            applied: false,
            matches,
            counts,
            truncation,
            application: {
                requested: input.apply,
                performed: false,
                countsArePreviewBased: true,
                secondPassExitCode: null
            },
            warnings: [
                ...warnings,
                ...extraWarnings
            ],
            durationMs: elapsed()
        });
    if (!input.apply) return dryRun();
    if (preview.truncated) {
        return failure("PREVIEW_TRUNCATED", `Preview exceeded maxMatches=${input.maxMatches} or was only partially salvaged; a truncated preview is never applied. Narrow paths or globs, then retry.`, "preview", elapsed(), {
            stderr: preview.stderr
        });
    }
    if (matches.length === 0) return dryRun([
        "Nothing to apply: the preview found no matches."
    ]);
    const remainingBudgetMs = input.timeoutMs - elapsed();
    if (remainingBudgetMs <= 0) {
        return failure("TIMEOUT", "The tool deadline expired during the preview pass; the mutation pass was not started.", "preview", elapsed(), {
            stderr: preview.stderr
        });
    }
    let applied;
    try {
        applied = await spawnSgRunner({
            sgPath,
            args: buildScanApplyArgs({
                ...input,
                paths: checkedPaths(hooks, matches),
                globs: undefined
            }),
            workdir,
            maxMatches: input.maxMatches,
            timeoutMs: remainingBudgetMs,
            signal
        });
    } catch (error) {
        if (error instanceof SgRunnerError) return runnerFailure(error, "apply");
        return failure("SG_FAILED", error instanceof Error ? error.message : String(error), "apply", elapsed());
    }
    return {
        schemaVersion: 1,
        ok: true,
        kind: "scan",
        workdir,
        applied: true,
        matches,
        counts,
        truncation,
        application: {
            requested: true,
            performed: true,
            countsArePreviewBased: true,
            secondPassExitCode: applied.exitCode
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
