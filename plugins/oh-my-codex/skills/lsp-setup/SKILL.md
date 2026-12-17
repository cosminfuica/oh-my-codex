---
name: lsp-setup
description: "Use OMO language-server diagnostics, symbols, navigation and rename previews, or diagnose an unavailable language server in a trusted project."
---

# Query a language server

In a trusted workspace discover the `oh_my_codex` tools. Servers can load project configuration, compilers and plugins. Follow the host's sandbox and approval rules. No server is installed automatically.

Use `lsp_diagnostics` with `filePath` and optionally `severity`. Directory pages cover up to 32 supported files. Repeat with the same path and filter, passing `nextCursor` as `cursor` and the returned `revision` until no cursor remains. Restart on drift. Review excluded files and narrow truncated results. Partial or filtered pages cannot certify a clean check. Run the project checks. For `lsp_symbols` choose `scope: "document"` or `scope: "workspace"` with a query and a representative file. Symbols and references are limited to 200 hits.

For `lsp_goto_definition`, `lsp_find_references`, `lsp_prepare_rename` and `lsp_rename`, supply a workspace `filePath`, a **one-based** `line` and a **zero-based** UTF-16 `character`. For example, `{"filePath":"src/a.ts","line":1,"character":6}` addresses the first character of `name` in `const name = 1`. Inspect references before renaming. Give `newName` to preview the workspace edit, verify every affected path, then repeat that exact request in the same bound turn with `apply: true` only for an authorized change. If inputs changed, review a new preview. Rerun diagnostics and project tests afterwards.

## CLI fallback

From the workspace root run `node "<this skill>/scripts/lsp.mjs" <operation> <relative-file> [line column [newName]]`.

| Operation | Inputs after the file | Result |
| --- | --- | --- |
| `diagnostics` | none | A pushed or pulled report for the open file |
| `symbols` | none | Document symbol tree |
| `definition`, `references`, `hover` | line, column | Locations or documentation |
| `prepareRename` | line, column | Candidate range |
| `rename` | line, column, new name | Proposed workspace edits only |

The CLI takes **both** line and column one-based. Returned LSP positions are zero-based in both interfaces. A transient empty diagnostics list is insufficient proof.

Prefer the project TypeScript compiler. Where it is absent, the helper accepts a valid absolute `tsserver.js` fallback in `$CODEX_HOME/oh-my-codex/settings.jsonc` (default `~/.codex/oh-my-codex/settings.jsonc`) at `lsp.typescript.initialization.tsserver.fallbackPath`. It ignores stale paths and never installs a compiler.

The helper uses an installed `typescript-language-server` with workspace TypeScript, `basedpyright-langserver` (or `OH_MY_CODEX_PYRIGHT=pyright` for `pyright-langserver`), `gopls`, `rust-analyzer`, `clangd` or `sourcekit-lsp`. Without a local or personal `tsserver.js`, a TypeScript 7 compiler on PATH can serve LSP directly. If a binary, server capability or project dependency is absent, use approved repository-native diagnostics and text or structural search. For plain JavaScript, check syntax with `node --check <file>` and run the actual consumer. This does not establish type correctness. State what could not be verified.
