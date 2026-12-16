import {
  ASTRA_DAG_RUN_VERIFICATION_DIRECTIVE,
  ASTRA_DAG_VERIFICATION_DIRECTIVE,
  DAG_VERIFICATION_DIRECTIVE,
} from "./native/task/handoff.mjs"

export const readGuidance =
  "Prefer omo_read by default for workspace text. For each known file, use mcp__oh_my_codex__omo_read first, including parallel reads. Pass a workspace-relative path and optional one-based offset and limit. Follow nextOffset for more lines. Reserve shell reads such as cat, head, tail and sed for explicit shell requests or when the reader is unavailable or unsuitable. Keep using search tools to locate matches and authorized host tools for plans, images and large files."

// Native task/usage-guidance.ts is a separate first-turn message. Codex
// delivers worker notifications itself and requires the lead to collect them.
export const taskUsage = [
  "<omo-codex-task>",
  readGuidance,
  "Use the available Codex agent tools only when delegation is permitted. Check the actual child handles with the host's list or status tool. Use omo_status separately for work recorded in a project graph.",
  "For a named OMO worker, get spawn from omo_task claim or call omo_role with role, optional category, a unique task_name suffix and task. Use its task_name, fork_turns none, assignment, configured Codex model and reasoning_effort where permitted. Do not rely on a role prefix in the message on desktop. Confirm the returned handle and delivery with omo_status detail workers.",
  "Use quick for mechanical edits, unspecified-low when unsure, unspecified-high for broad coordination, deep for tracing one mechanism, and ultrabrain for the hardest reasoning. Use named roles for search, research and review.",
  "Send updates with the host's message tool. A follow-up may restart an idle agent. Interrupt a worker to stop its execution. Pausing or cancelling a ledger alone cannot stop a worker.",
  "Continue independent work while results arrive. When dependent on an outstanding result, wait using the host's agent tool. Collect and verify worker results before finishing.",
  "</omo-codex-task>",
].join("\n")

// Keep the narrow model-core/src/model-family-detectors.ts predicate. The
// Astra category selector is broader than the DAG completion selector.
export function graphCheck(model, scope) {
  const name = model?.trim().toLowerCase().split("/").at(-1) ?? ""
  const astra =
    /^gpt-6(?:\.2)?-astra(?:-(?:fast|ultrafast))?(?:(?:\s*:\s*|\s+)(?:none|minimal|low|medium|high|xhigh|max|auto)|\s*\((?:none|minimal|low|medium|high|xhigh|max|auto)\))?$/.test(
      name,
    )
  if (!astra) return DAG_VERIFICATION_DIRECTIVE
  return scope === "run" ? ASTRA_DAG_RUN_VERIFICATION_DIRECTIVE : ASTRA_DAG_VERIFICATION_DIRECTIVE
}
