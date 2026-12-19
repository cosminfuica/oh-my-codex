// Codex owns the menu. A command delivered as user text is guidance only.
const memory = {
  palace: "browse to group local project topics by origin and freshness. Open the selected key with read.",
  memfs: "browse, then read or history for a selected key. No filesystem mount.",
  remember:
    "remember only the explicit project fact the user supplied. Check conflicts and verify the resulting note or pending review.",
  init: "readiness and onboarding. Wait for an explicit step before saving progress or selecting a source.",
  doctor: "health and audit. Report freshness, damaged storage and pending changes without writing.",
  recompile:
    "rebuild the temporary search index. Check the returned counts. Do not repair or rewrite the store.",
  "memory-repository": "status and history for the selected project topic. Do not open unrelated stores.",
  sleeptime: "audit and review pending changes on request. No background work or scheduling.",
  reflect:
    "reflect after verified work only. Respect learning opt-outs and check whether anything was saved.",
  dream:
    "audit for overlapping topics. Preview consolidation only on explicit source selection. Approval is separate.",
  search: "search with the requested terms. Check sources and freshness before relying on a result.",
  people:
    "search only approved project notes for the requested public role. No identity graph, personal profiles or history scan.",
  facts: "list with kind fact, then read and check the sources of the selected notes.",
  agreements:
    "list with kind agreement and review pending corrections. Never infer consent from existing notes.",
}

const feedback =
  "Use omo_status detail feedback on the selected run to draft a redacted local report. For a plugin problem, even without a run, record the symptom locally with omo_feedback. Send only to an authorized destination after explicit permission and verify the receipt."
const side = [
  "omo-relay",
  "Use the host's create_side_chat only on an explicit request to open a side chat. It inherits context. Use the user's topic if provided. If unavailable, explain the limitation without forking or messaging another thread.",
]
const routes = {
  btw: side,
  side,
  handoff: [
    "omo-relay",
    "Use omo_status detail handoff for the selected owned run. Prepare a local summary of progress, verified evidence, open effects and next steps. No send or ownership transfer.",
  ],
  goal: [
    "ulw-loop",
    "Inspect get_goal when available and omo_loop status for this thread. With no argument report status only. Apply only the user's exact goal action through available Codex controls. On pause or clear stop work and preserve local evidence. Never replace an unrelated goal or infer completion.",
  ],
  "stop-continuation": [
    "continuation",
    "Stop continuation for this request. Preserve checkpoints and report outstanding workers or host goals separately. Never claim a worker stopped without confirmation.",
  ],
  feedback: ["feedback", feedback],
  bug: ["feedback", feedback],
  computer: [
    "browser",
    "Use the browser skill and an authorized Codex computer surface. Confirm the current target and independently verify each effect. Stop on denial.",
  ],
  remote: [
    "omo-relay",
    "Use the omo-relay skill for a redacted handoff. Require explicit permission, exact target and a receipt for live delivery.",
  ],
  tasks: [
    "tasks",
    "Use omo_status detail overview and team for the selected run. Reconcile active workers with the Codex agent list.",
  ],
  dag: [
    "tasks",
    "Use omo_status detail dag with the run key. Page with revision, then use wait with after set to position for changes.",
  ],
  "task-kill": [
    "tasks",
    "Verify the requested run, id and current attempt in omo_status. Only if explicitly authorized use omo_workflow cancel_task with reason, interrupt the exact returned target through Codex, verify termination and recheck cancellation. Never assume a stop.",
  ],
}

export function shortcuts(requests, settings) {
  const hints = new Set()
  for (const token of requests) {
    if (hints.size === 8) break
    const name = /^\/([a-z-]+)$/.exec(token)?.[1]
    if (!name) continue
    const route = Object.hasOwn(memory, name)
      ? ["memory", "Use omo_memory action " + memory[name]]
      : Object.hasOwn(routes, name) && routes[name]
    if (!route) continue
    const [feature, hint] = route
    const disabled =
      settings[feature] === false ||
      settings.disabledSkills.includes(feature) ||
      (["search", "people"].includes(name) && !settings.memoryPolicy.search) ||
      (name === "reflect" && !settings.memoryPolicy.reflection) ||
      (feature === "omo-relay" && !settings.handoff) ||
      (name === "init" && settings.disabledSkills.includes("onboarding"))
    hints.add(token + " in Codex. " + (disabled ? "Disabled in Oh My Codex settings." : hint))
  }
  return [...hints]
}
