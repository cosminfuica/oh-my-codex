# Modified for Codex

This plugin includes modified portions of [oh-my-openagent v5.1.132](https://github.com/code-yeongyu/oh-my-openagent/tree/8917105d166d7290ae9d0faa288b307af469d183), including the OMO Native GPT directive, agent and category prompts, workflows, skills, related helpers and reference material. The changes adapt tool names, role delivery, state, permissions and verification to Codex. The upstream [Sustainable Use License](licenses/oh-my-openagent.md) applies to that material. Retain its terms and notices with any copy.

The GPT presets under `prompts/presets` are maintained locally and were originally rendered using [Senpi](https://github.com/code-yeongyu/senpi/tree/3b66d21144e7d3ce3f2eb9d3b8a56556d8d1fc3d) version `2026.12.15-5` with Codex as the host. Workstation details and file tools come from the running host. See the [MIT notice](licenses/senpi.txt).

The [shared ULW Loop toolkit](lib/native/ulw-loop) used by OMO Native was transpiled to JavaScript modules and adapted to the local Codex review policy. Its [MIT license](licenses/ulw-loop.txt) and [notice](licenses/ulw-loop-notice.txt) are included.

The [AST tools](lib/native/ast-grep) adapt the Native `packages/ast-grep-mcp` parsers, schemas, process runner and operations to the Codex workspace and permission checks. The [worker and graph messages](lib/handoffs.mjs) and [skill composition](lib/skills.mjs) adapt the upstream `senpi-task` completion directives, worker prompts and skill handling. These portions retain the upstream Sustainable Use License. The external ast-grep executable is installed separately.

Original code written for this repository uses the [Apache License 2.0](licenses/Apache-2.0.txt). This does not relicense upstream or third-party contributions. Additional third-party notices accompany the corresponding skills.

This is an independent adaptation.
