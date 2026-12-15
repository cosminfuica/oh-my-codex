import {
  ASTRA_DAG_RUN_VERIFICATION_DIRECTIVE,
  ASTRA_DAG_VERIFICATION_DIRECTIVE,
  DAG_VERIFICATION_DIRECTIVE,
} from "./native/task/handoff.mjs"

// Native task/usage-guidance.ts is a separate first-turn message. Codex
// delivers worker notifications itself and requires the lead to collect them.
export const taskUsage = [
  "<omo-codex-task>",
  "Use the available Codex agent tools only when delegation is permitted. Check the actual child handles with the host's list or status tool. Use omo_status separately for work recorded in a project graph.",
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
