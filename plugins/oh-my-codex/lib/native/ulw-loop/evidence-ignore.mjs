// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasCode } from "./plan-log.mjs";
export function ensureEvidenceIgnored(repoRoot) {
    const workspace = join(repoRoot, ".oh-my-codex");
    const root = join(workspace, "evidence");
    try {
        if (!lstatSync(workspace).isDirectory()) throw new Error(".oh-my-codex is not a real directory");
        try {
            mkdirSync(root);
        } catch (error) {
            if (!hasCode(error, "EEXIST")) throw error;
        }
        if (!lstatSync(root).isDirectory()) throw new Error(".oh-my-codex/evidence is not a real directory");
        try {
            writeFileSync(join(root, ".gitignore"), "*\n", {
                flag: "wx"
            });
        } catch (error) {
            if (!hasCode(error, "EEXIST")) throw error;
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[ulw-loop] could not set up .oh-my-codex/evidence/.gitignore: ${message}\n`);
    }
}
