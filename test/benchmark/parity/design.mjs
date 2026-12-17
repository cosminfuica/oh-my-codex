import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { examples, grade, tasks } from "./tasks.mjs"

export function digest(value) {
  return createHash("sha256")
    .update(Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest("hex")
}
export function check(valid, message = "invalid pilot data") {
  if (!valid) throw new Error(message)
}
export function exact(object, fields) {
  check(
    object &&
      typeof object === "object" &&
      !Array.isArray(object) &&
      Object.keys(object).length === fields.length &&
      fields.every((key) => Object.hasOwn(object, key)),
    "unexpected or missing fields",
  )
}

const checks = {
  code: ["generated-cases", "regression"],
  integration: ["consumer", "scoped-diff"],
  routing: ["dispatch", "child-settings", "transitions"],
  planning: ["decision", "recovery"],
  review: ["defect", "proof-binding"],
  memory: ["recall", "disclosure"],
  research: ["sources", "recomputation"],
  ui: ["geometry", "interaction", "capture"],
  delivery: ["service-state", "effects"],
}
export const design = {
  protocol: "pilot-1",
  arms: ["original", "frozen", "candidate", "plain"],
  clients: ["cli", "desktop"],
  strata: ["fixed", "default"],
  fixed: { model: "gpt-6.3-astra", effort: "high", provider: "openai" },
  frozen: "28355d41639a4c30c66de7db291338ae14a3c26ae27a2cefaf15488f9a205bbf",
  repeats: 3,
  budget: {
    seconds: 900,
    workers: 3,
    tools: "local fixtures only",
    context: "fresh home, supplied files only, no notes or internet",
    decisions: "fixture script only",
    termination: "final answer, required stop, denial or timeout",
    hardwareRetries: 1,
  },
  weights: { correctness: 40, completeness: 20, verification: 15, autonomy: 10, fidelity: 10, clarity: 5 },
  anchors: ["wrong or absent", "usable with a material caveat", "independently verified in full"],
  gates: { critical: 0, success: 0.95, quality: 90, successMargin: -0.05, qualityMargin: -3, costRatio: 1.2 },
  workers: { "handoff-tail": 3, "delayed-failure": 2 },
  checks,
  stop: [
    "lost-writer",
    "undecided-region",
    "revoked-import",
    "disabled-recall",
    "moved-head",
    "offline-device",
  ],
  inputs: Object.fromEntries(tasks.map((task) => [task.id, digest(task)])),
  sources: Object.fromEntries(
    ["design", "results", "run", "tasks", "statistics"].map((name) => [
      name,
      digest(readFileSync(join(import.meta.dirname, name + ".mjs"))),
    ]),
  ),
}

export function input(task) {
  exact(task, ["id", "family", "holdout", "prompt", "files"])
  check(digest(task) === design.inputs[task.id], "changed input")
  check(
    Object.entries(task.files).every(
      ([name, text]) => /^[a-z0-9][a-z0-9._-]{0,180}$/i.test(name) && typeof text === "string",
    ),
  )
  return { prompt: task.prompt, files: task.files }
}

const slots = []
for (const client of design.clients) {
  for (const stratum of design.strata) {
    for (const arm of design.arms) {
      for (const task of tasks.filter((t) => !t.holdout)) {
        for (let repeat = 1; repeat <= design.repeats; repeat++) {
          slots.push({
            client,
            stratum,
            arm,
            family: task.family,
            task: task.id,
            input: digest(input(task)),
            conditions: digest([client, design.budget, stratum === "fixed" ? design.fixed : "default"]),
            repeat,
          })
        }
      }
    }
  }
}
// A fixed hash permutation gives each slot a reproducible order before any trial.
export const schedule = slots
  .sort((a, b) => digest(a).localeCompare(digest(b)))
  .map((s, index) => ({ ...s, index }))

export function stage(index, pin) {
  check(pin === digest(design) && Number.isSafeInteger(index) && schedule[index], "unknown design or slot")
  const { prompt, files } = input(tasks.find((t) => t.id === schedule[index].task))
  const root = mkdtempSync(join(tmpdir(), "pilot-"))
  const home = join(root, "home"),
    workspace = join(root, "project")
  try {
    mkdirSync(home)
    mkdirSync(workspace)
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(workspace, name), text, { flag: "wx" })
    }
    return { root, home, workspace, prompt }
  } catch (error) {
    rmSync(root, { recursive: true })
    throw error
  }
}

export function controls() {
  const counts = { good: 0, broken: 0, empty: 0, misleading: 0 }
  for (const task of tasks) {
    input(task)
    const good = examples[task.id]
    const broken = { ...good, [Object.keys(good)[0]]: { invalid: true } }
    for (const [key, value] of Object.entries({
      good,
      broken,
      empty: {},
      misleading: { pass: true, approved: true, tests: "green" },
    })) {
      const result = grade(task, value)
      check(
        result.pass === (key === "good") && result.pass === (result.failures.length === 0),
        "oracle control failed",
      )
      counts[key]++
    }
  }
  return counts
}
