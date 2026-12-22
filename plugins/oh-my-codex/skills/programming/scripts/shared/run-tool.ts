/** Common project creation and tool execution for the language scaffolders. */

import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"

// Reserve the leaf before any generator can adopt or overwrite an existing project.
export function reserveProject(path: string): boolean {
  mkdirSync(dirname(path), { recursive: true })
  try {
    mkdirSync(path)
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false
    throw error
  }
}

export type ToolOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "failed"; readonly status: number | null; readonly stderr: string }

export function runTool(command: string, args: readonly string[], cwd?: string): ToolOutcome {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" })
  if (result.error !== undefined) return { kind: "unavailable", reason: result.error.message }
  if (result.status === 0) return { kind: "ok" }
  return { kind: "failed", status: result.status, stderr: result.stderr }
}

export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`)
}
