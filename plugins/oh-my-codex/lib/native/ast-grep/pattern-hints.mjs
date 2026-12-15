// Modified for Codex from OMO v5.1.118, packages/ast-grep-mcp/src/pattern-hints.ts. See NOTICE.md.
const LANGUAGES = new Set([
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
]);
const LANG_ALIASES = {
    js: "javascript",
    jsx: "javascript",
    ts: "typescript",
    py: "python",
    py3: "python",
    rb: "ruby",
    rs: "rust",
    kt: "kotlin",
    ex: "elixir",
    hs: "haskell",
    sh: "bash",
    zsh: "bash",
    cc: "cpp",
    "c++": "cpp",
    cxx: "cpp",
    cs: "csharp",
    yml: "yaml",
    sol: "solidity",
    golang: "go"
};
const RE_BACKSLASH = /\\w|\\d|\\s|\\b/;
const RE_DOT_STAR = /(?<!\$)\.\*|(?<!\$)\.\+/;
function isRegexCharClass(pattern) {
    const trimmed = pattern.trim();
    if (!/^\[\^?[^\]]+\]$/.test(trimmed)) return false;
    const inner = trimmed.replace(/^\[\^?/, "").replace(/\]$/, "");
    if (inner.includes(",")) return false;
    if (/[a-zA-Z0-9]-[a-zA-Z0-9]/.test(inner)) return true;
    if (/^\[\^/.test(trimmed)) return true;
    if (/[_. ]/.test(inner)) return true;
    return false;
}
const RE_DOUBLE_DOLLAR = /(?<!\$)\$\$(?!\$)[A-Za-z_]/;
const RE_ANY_METAVAR = /(?<!\$)\$(?!\$)([A-Za-z_][A-Za-z0-9_]*)/g;
const RE_PY_TRAILING_COLON = /^\s*(?:def|class)\s+\$?\w+[^:]*:\s*$/m;
const RE_JS_INCOMPLETE = /^\s*(?:async\s+)?function\s+\$?\w+(?:\([^)]*\))?\s*$/m;
const RE_GO_INCOMPLETE = /^\s*func\s+\$?\w+(?:\([^)]*\))?\s*$/m;
const RE_RUST_INCOMPLETE = /^\s*fn\s+\$?\w+(?:\([^)]*\))?\s*$/m;
function normalizeLanguage(lang) {
    if (typeof lang !== "string") return null;
    const lower = lang.toLowerCase();
    const canonical = LANG_ALIASES[lower] ?? lower;
    return LANGUAGES.has(canonical) ? canonical : null;
}
function findAlternation(pattern) {
    const stripped = pattern.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "");
    if (stripped.includes("||")) return false;
    return /(?:\w|\$\w+|\w+\(\))\s*\|\s*(?:\w|\$\w+|\w+\(\))/.test(stripped);
}
function isValidPaths(paths) {
    if (!Array.isArray(paths)) return false;
    if (paths.length === 0) return false;
    return paths.every((p)=>typeof p === "string" && p.length > 0);
}
function isValidLimit(limit) {
    return typeof limit === "number" && Number.isFinite(limit) && Number.isInteger(limit) && limit > 0;
}
export function extractMetavars(text) {
    const single = new Set();
    const multi = new Set();
    const reMulti = /\$\$\$([A-Z][A-Z0-9_]*)/g;
    let m;
    while((m = reMulti.exec(text)) !== null){
        multi.add(m[1]);
    }
    const reSingle = /(?<!\$)\$(?!\$)([A-Z][A-Z0-9_]*)/g;
    while((m = reSingle.exec(text)) !== null){
        single.add(m[1]);
    }
    return {
        single,
        multi
    };
}
export function validatePatternHints(pattern, language, opts = {}) {
    const force = opts.force ?? false;
    const hints = [];
    if (pattern.trim().length === 0) {
        hints.push({
            code: "PATTERN_EMPTY",
            severity: "always-reject",
            message: "Pattern is empty."
        });
    }
    const canonical = normalizeLanguage(language);
    if (canonical === null) {
        hints.push({
            code: "LANGUAGE_UNSUPPORTED",
            severity: "always-reject",
            message: `Language '${language}' is not supported. Use one of the 25 ast-grep languages.`
        });
    }
    if (opts.paths !== undefined && !isValidPaths(opts.paths)) {
        hints.push({
            code: "INVALID_PATH",
            severity: "always-reject",
            message: "Paths must be a non-empty array of non-empty strings."
        });
    }
    if (opts.limit !== undefined && !isValidLimit(opts.limit)) {
        hints.push({
            code: "INVALID_LIMIT",
            severity: "always-reject",
            message: "Limit must be a positive finite integer."
        });
    }
    const alwaysReject = hints.find((h)=>h.severity === "always-reject");
    if (alwaysReject) {
        return {
            ok: false,
            rejected: true,
            code: alwaysReject.code,
            hints
        };
    }
    if (RE_BACKSLASH.test(pattern)) {
        hints.push({
            code: "REGEX_BACKSLASH_ESCAPE",
            severity: "reject",
            message: "Backslash escapes (\\w, \\d, \\s, \\b) are regex, not ast-grep. Use $VAR for identifiers."
        });
    }
    if (RE_DOT_STAR.test(pattern)) {
        hints.push({
            code: "REGEX_DOT_STAR",
            severity: "reject",
            message: "'.*' and '.+' are regex wildcards. Use $$$ for multiple nodes or $VAR for one."
        });
    }
    if (isRegexCharClass(pattern)) {
        hints.push({
            code: "REGEX_CHAR_CLASS",
            severity: "reject",
            message: "Character classes like [a-z] are regex syntax. ast-grep has no AST equivalent."
        });
    }
    if (canonical === "python" && RE_PY_TRAILING_COLON.test(pattern)) {
        hints.push({
            code: "PATTERN_INCOMPLETE_FORM",
            severity: "reject",
            message: "Python pattern has trailing ':'. Drop the colon: 'def $FUNC($$$)' or 'class $C($$$)'."
        });
    }
    if ((canonical === "javascript" || canonical === "typescript" || canonical === "tsx") && RE_JS_INCOMPLETE.test(pattern)) {
        hints.push({
            code: "PATTERN_INCOMPLETE_FORM",
            severity: "reject",
            message: "JS/TS function pattern is incomplete. Add params and body: 'function $NAME($$$) { $$$ }'."
        });
    }
    if (canonical === "go" && RE_GO_INCOMPLETE.test(pattern)) {
        hints.push({
            code: "PATTERN_INCOMPLETE_FORM",
            severity: "reject",
            message: "Go function pattern is incomplete. Add params and body: 'func $NAME($$$) { $$$ }'."
        });
    }
    if (canonical === "rust" && RE_RUST_INCOMPLETE.test(pattern)) {
        hints.push({
            code: "PATTERN_INCOMPLETE_FORM",
            severity: "reject",
            message: "Rust fn pattern is incomplete. Add params and body: 'fn $NAME($$$) -> $RET { $$$ }'."
        });
    }
    if (RE_DOUBLE_DOLLAR.test(pattern)) {
        hints.push({
            code: "METAVAR_DOUBLE_DOLLAR",
            severity: "reject",
            message: "$$NAME is invalid. Use $$$NAME for multi-node capture or $NAME for single."
        });
    }
    let m;
    RE_ANY_METAVAR.lastIndex = 0;
    while((m = RE_ANY_METAVAR.exec(pattern)) !== null){
        const name = m[1];
        if (name === "_") continue;
        if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
            hints.push({
                code: "INVALID_METAVAR_NAME",
                severity: "reject",
                message: `Metavariable name $${name} must be UPPERCASE (e.g. $${name.toUpperCase()}) or use $_ for wildcard.`
            });
            break;
        }
    }
    if (findAlternation(pattern)) {
        hints.push({
            code: "BARE_ALTERNATION",
            severity: "warn",
            message: "Literal '|' may be a TS union or bitwise-or. If regex alternation, use separate calls."
        });
    }
    const hardReject = hints.find((h)=>h.severity === "reject");
    if (hardReject && !force) {
        return {
            ok: false,
            rejected: true,
            code: "PATTERN_HINT_REJECTED",
            hints
        };
    }
    return {
        ok: true,
        rejected: false,
        code: null,
        hints
    };
}
export function validateRewriteHints(pattern, rewrite, language, opts = {}) {
    const force = opts.force ?? false;
    const patternResult = validatePatternHints(pattern, language, opts);
    const hints = [
        ...patternResult.hints
    ];
    if (patternResult.rejected && patternResult.code !== "PATTERN_HINT_REJECTED") {
        return patternResult;
    }
    const pm = extractMetavars(pattern);
    const rm = extractMetavars(rewrite);
    const patternNames = new Set([
        ...pm.single,
        ...pm.multi
    ]);
    const rewriteNames = new Set([
        ...rm.single,
        ...rm.multi
    ]);
    for (const name of rewriteNames){
        if (!patternNames.has(name)) {
            hints.push({
                code: "REWRITE_UNBOUND_METAVARIABLE",
                severity: "always-reject",
                message: `Rewrite uses metavariable $${name} not captured by pattern.`
            });
            break;
        }
    }
    for (const name of rewriteNames){
        if (!patternNames.has(name)) continue;
        const pSingle = pm.single.has(name);
        const pMulti = pm.multi.has(name);
        const rSingle = rm.single.has(name);
        const rMulti = rm.multi.has(name);
        if (pSingle && !pMulti && rMulti && !rSingle || pMulti && !pSingle && rSingle && !rMulti) {
            hints.push({
                code: "REWRITE_CARDINALITY_MISMATCH",
                severity: "always-reject",
                message: `Metavariable ${name} cardinality mismatch between pattern and rewrite.`
            });
            break;
        }
    }
    const alwaysReject = hints.find((h)=>h.severity === "always-reject");
    if (alwaysReject) {
        return {
            ok: false,
            rejected: true,
            code: alwaysReject.code,
            hints
        };
    }
    if (patternResult.rejected && !force) {
        return {
            ok: false,
            rejected: true,
            code: "PATTERN_HINT_REJECTED",
            hints
        };
    }
    return {
        ok: true,
        rejected: false,
        code: null,
        hints
    };
}
