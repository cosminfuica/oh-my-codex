// Modified for Codex from OMO v5.1.118, packages/ast-grep-mcp/src/mcp.ts. See NOTICE.md.
import { SEARCH_TOOL_NAME, SEARCH_TOOL_DESCRIPTION } from "./tools/search.mjs";
import { REWRITE_TOOL_NAME, REWRITE_TOOL_DESCRIPTION } from "./tools/rewrite.mjs";
import { SCAN_TOOL_NAME, SCAN_TOOL_DESCRIPTION } from "./tools/scan.mjs";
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
const PATTERN_BYTES_NOTE = "Max 16 KiB (16384 BYTES, UTF-8): the limit counts bytes, not characters.";
const REWRITE_BYTES_NOTE = "Max 64 KiB (65536 BYTES, UTF-8): the limit counts bytes, not characters.";
const INLINE_RULES_BYTES_NOTE = "Max 64 KiB (65536 BYTES, UTF-8): the limit counts bytes, not characters.";
const pathsSchema = {
    type: "array",
    minItems: 1,
    maxItems: 64,
    items: {
        type: "string",
        minLength: 1,
        maxLength: 4096
    },
    description: "Files or directories to search. Required: there is no implicit '.' default."
};
const globsSchema = {
    type: "array",
    maxItems: 32,
    items: {
        type: "string",
        minLength: 1,
        maxLength: 1024
    },
    description: "Optional include/exclude globs passed through to ast-grep."
};
const workdirSchema = {
    type: "string",
    minLength: 1,
    maxLength: 4096,
    description: "Directory inside the bound Codex workspace. Defaults to its root."
};
const maxMatchesSchema = {
    type: "integer",
    minimum: 1,
    maximum: 500,
    description: "Maximum matches to return (default 50)."
};
const timeoutMsSchema = {
    type: "integer",
    minimum: 1000,
    maximum: 300000,
    description: "Whole-call timeout budget in milliseconds (default 300000)."
};
const includeHiddenSchema = {
    type: "boolean",
    description: "Include hidden files (--no-ignore hidden)."
};
const followSymlinksSchema = {
    type: "boolean",
    description: "Leave false. The Codex adapter does not cross symlinks."
};
export const AST_GREP_MCP_TOOLS = [
    {
        name: SEARCH_TOOL_NAME,
        description: SEARCH_TOOL_DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                pattern: {
                    type: "string",
                    minLength: 1,
                    description: `ast-grep pattern: code, not regex. ${PATTERN_BYTES_NOTE}`
                },
                language: {
                    type: "string",
                    enum: [
                        ...LANGUAGES
                    ],
                    description: "Language the pattern must parse in."
                },
                paths: pathsSchema,
                workdir: workdirSchema,
                globs: globsSchema,
                selector: {
                    type: "string",
                    minLength: 1,
                    maxLength: 128,
                    description: "Optional sub-node selector."
                },
                strictness: {
                    type: "string",
                    enum: [
                        ...STRICTNESS
                    ],
                    description: "Match strictness (default smart)."
                },
                maxMatches: maxMatchesSchema,
                timeoutMs: timeoutMsSchema,
                includeHidden: includeHiddenSchema,
                followSymlinks: followSymlinksSchema,
                force: {
                    type: "boolean",
                    description: "Bypass non-fatal pattern hint rejections."
                }
            },
            required: [
                "pattern",
                "language",
                "paths"
            ],
            additionalProperties: false
        }
    },
    {
        name: REWRITE_TOOL_NAME,
        description: REWRITE_TOOL_DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                pattern: {
                    type: "string",
                    minLength: 1,
                    description: `ast-grep pattern: code, not regex. ${PATTERN_BYTES_NOTE}`
                },
                rewrite: {
                    type: "string",
                    description: `Replacement code; empty deletes the match. ${REWRITE_BYTES_NOTE}`
                },
                language: {
                    type: "string",
                    enum: [
                        ...LANGUAGES
                    ],
                    description: "Language the pattern must parse in."
                },
                paths: pathsSchema,
                workdir: workdirSchema,
                globs: globsSchema,
                selector: {
                    type: "string",
                    minLength: 1,
                    maxLength: 128,
                    description: "Optional sub-node selector."
                },
                strictness: {
                    type: "string",
                    enum: [
                        ...STRICTNESS
                    ],
                    description: "Match strictness (default smart)."
                },
                apply: {
                    type: "boolean",
                    description: "Write the rewrite to disk. Default false (dry run)."
                },
                maxMatches: maxMatchesSchema,
                timeoutMs: timeoutMsSchema,
                includeHidden: includeHiddenSchema,
                followSymlinks: followSymlinksSchema,
                force: {
                    type: "boolean",
                    description: "Bypass non-fatal pattern hint rejections."
                }
            },
            required: [
                "pattern",
                "rewrite",
                "language",
                "paths"
            ],
            additionalProperties: false
        }
    },
    {
        name: SCAN_TOOL_NAME,
        description: SCAN_TOOL_DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                ruleFile: {
                    type: "string",
                    minLength: 1,
                    maxLength: 4096,
                    description: "Path to a YAML rule file. Mutually exclusive with inlineRules."
                },
                inlineRules: {
                    type: "string",
                    minLength: 1,
                    description: `Inline YAML rule text. Mutually exclusive with ruleFile. ${INLINE_RULES_BYTES_NOTE}`
                },
                paths: pathsSchema,
                workdir: workdirSchema,
                globs: globsSchema,
                maxMatches: maxMatchesSchema,
                timeoutMs: timeoutMsSchema,
                includeHidden: includeHiddenSchema,
                followSymlinks: followSymlinksSchema,
                includeMetadata: {
                    type: "boolean",
                    description: "Include rule metadata in each match."
                },
                apply: {
                    type: "boolean",
                    description: "Write rule fixes to disk. Default false (dry run)."
                }
            },
            required: [
                "paths"
            ],
            additionalProperties: false
        }
    }
];
