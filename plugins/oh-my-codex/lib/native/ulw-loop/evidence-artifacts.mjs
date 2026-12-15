// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { UlwLoopError } from "./types.mjs";
function fail(message, code, details) {
    throw new UlwLoopError(message, code, {
        details
    });
}
function stored(repoRoot, absolute) {
    const rel = relative(repoRoot, absolute);
    const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
    return inside ? rel.split(sep).join("/") : absolute;
}
export function resolveEvidenceArtifacts(repoRoot, artifacts) {
    if (artifacts === undefined) return undefined;
    const seen = new Set();
    const resolved = [];
    for (const [index, candidate] of artifacts.entries()){
        const path = typeof candidate === "string" ? candidate.trim() : "";
        if (!path) fail(`Artifact ${index + 1} must be a non-empty path.`, "ULW_LOOP_ARGUMENT_INVALID", {
            index
        });
        const absolute = resolve(repoRoot, path);
        if (!existsSync(absolute)) fail(`Evidence artifact does not exist: ${path} (resolved to ${absolute}).`, "ULW_LOOP_EVIDENCE_ARTIFACT_MISSING", {
            path,
            resolved: absolute
        });
        const value = stored(repoRoot, absolute);
        if (!seen.has(value)) {
            seen.add(value);
            resolved.push(value);
        }
    }
    return resolved;
}
