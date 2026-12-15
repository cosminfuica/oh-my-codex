// OMO v5.1.118, formatter/formatter.ts. Adapted for Codex, see NOTICE.md.
import { basename, extname } from "node:path"
export const formatOnMutationDefaults = {
    mode: "best-effort",
    maxFileBytes: 1_048_576,
    timeoutMs: 3_000
};
export function resolveFormatMode(config, language) {
    if (config.languages?.[language] === false) return "off";
    return config.mode ?? "best-effort";
}
export const bunFormatter = {
    tool: "bun format",
    command: "bun",
    args: [
        "format",
        "--write"
    ]
};
export function detectFormatter(markers, filePath, configText = "") {
    const name = basename(filePath);
    const ext = extname(filePath);
    if (markers.includes("biome.json") || markers.includes("biome.jsonc")) return {
        tool: "biome",
        command: "biome",
        args: [
            "format",
            "--write"
        ]
    };
    if (markers.some((m)=>m === ".prettierrc" || m.startsWith(".prettierrc") || m === "prettier.config.js" || m.startsWith("prettier.config."))) return {
        tool: "prettier",
        command: "prettier",
        args: [
            "--write"
        ]
    };
    if (markers.includes("rustfmt.toml") || markers.includes("Cargo.toml")) return ext === ".rs" ? {
        tool: "rustfmt",
        command: "rustfmt",
        args: []
    } : undefined;
    if (markers.includes("go.mod")) return ext === ".go" ? {
        tool: "gofmt",
        command: "gofmt",
        args: [
            "-w"
        ]
    } : undefined;
    if ((markers.includes("ruff.toml") || markers.includes("pyproject.toml") && /^\s*\[tool\.ruff\]/m.test(configText)) && ext === ".py") return {
        tool: "ruff",
        command: "ruff",
        args: [
            "format"
        ]
    };
    return undefined;
}
