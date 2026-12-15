---
name: lsp-setup
description: "Use OMO language-server diagnostics, symbols, navigation and rename previews, or diagnose an unavailable language server in a trusted project."
---

# Query a language server

Use existing Codex language tools where available. Otherwise, from the trusted workspace root run `node "<this skill>/scripts/lsp.mjs" <operation> <relative-file> [line column [newName]]`. Servers can load workspace configuration and project tooling. Follow the host's sandbox and approval rules. No server is installed by the helper.

| Operation | Inputs after the file | Result |
| --- | --- | --- |
| `diagnostics` | none | A pushed or pulled report for the open file |
| `symbols` | none | Document symbol tree |
| `definition`, `references`, `hover` | line, column | Locations or documentation |
| `prepareRename` | line, column | Candidate range |
| `rename` | line, column, new name | Proposed workspace edits only |

Input positions are one-based UTF-16. Returned LSP positions are zero-based. Inspect definitions and references before renaming. Check edit scope, generated files and public contracts, apply accepted edits through Codex, then rerun the compiler and relevant tests. A transient empty diagnostics list is insufficient proof.

Prefer the project TypeScript compiler. Where it is absent, the helper accepts a valid absolute `tsserver.js` fallback in `$CODEX_HOME/oh-my-codex/settings.jsonc` (default `~/.codex/oh-my-codex/settings.jsonc`) at `lsp.typescript.initialization.tsserver.fallbackPath`. It ignores stale paths and never installs a compiler.

The helper uses an installed `typescript-language-server` with workspace TypeScript, `basedpyright-langserver` (or `OH_MY_CODEX_PYRIGHT=pyright` for `pyright-langserver`), `gopls`, `rust-analyzer`, `clangd` or `sourcekit-lsp`. If a binary, server capability or project dependency is absent, use repository-native diagnostics and text or structural search. State what could not be verified.
