import cloudflare from "@cloudflare/oxlint-config"
import { defineConfig } from "oxlint"

export default defineConfig({
  extends: [cloudflare],
  env: { ...cloudflare.env, browser: false },
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    // Regenerated from pinned upstream sources by scripts/native-*.mjs.
    "plugins/oh-my-codex/lib/native/**",
    "plugins/oh-my-codex/skills/{debugging,frontend,programming,ulw-plan,ulw-research,visual-qa}/**",
    // Recorded benchmark inputs must remain byte-for-byte reproducible.
    "test/benchmark/{cache,intervals}/**",
  ],
  rules: {
    // Keep short guard clauses inline and require braces around multiline bodies.
    curly: ["error", "multi-line"],
  },
  overrides: [
    {
      // These validators explicitly reject ASCII control characters in paths and API keys.
      files: ["plugins/oh-my-codex/lib/{storage,mcp/remote}.mjs"],
      rules: { "no-control-regex": "off" },
    },
    {
      // Command entry points write results to stdout and errors to stderr.
      files: [
        "plugins/oh-my-codex/bin/*.mjs",
        "plugins/oh-my-codex/skills/*/scripts/*.mjs",
        "scripts/*.mjs",
        "test/benchmark/*.mjs",
        "test/codex-smoke.mjs",
      ],
      rules: { "no-console": ["error", { allow: ["log", "error"] }] },
    },
    {
      // Keep fixture builders local to the test that defines their data format.
      files: ["test/*.test.mjs"],
      rules: { "unicorn/consistent-function-scoping": "off" },
    },
  ],
})
