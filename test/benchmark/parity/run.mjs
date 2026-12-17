import { readFileSync } from "node:fs"
import { controls, design, digest, schedule, stage } from "./design.mjs"
import { evaluate } from "./results.mjs"

async function readBundle(optional = false) {
  const parts = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 32 * 1024 * 1024) throw new Error("bundle exceeds 32 MiB")
    parts.push(chunk)
  }
  if (optional && !size) return undefined
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"))
  } catch {
    throw new Error("invalid bundle JSON")
  }
}

async function run([command, ...args]) {
  if (digest(design) !== readFileSync(new URL("./pilot.sha256", import.meta.url), "utf8").trim()) {
    throw new Error("pilot design changed")
  }
  if (command === "design" && !args.length) return { pin: digest(design), design, schedule }
  if (command === "controls" && !args.length) return controls()
  if (command === "stage" && args.length === 2 && /^\d+$/.test(args[0])) {
    return stage(Number(args[0]), args[1])
  }
  if (
    command === "report" &&
    !args.length &&
    (process.stdin.isTTY || (await readBundle(true)) === undefined)
  ) {
    return empty()
  }
  if (["report", "blind"].includes(command) && args.length === 4) {
    return evaluate(await readBundle(), args, command === "blind")
  }
  throw new Error(
    "expected design, controls, stage INDEX PIN or blind/report DESIGN IDENTITIES OBSERVATIONS REVIEWS",
  )
}

function empty() {
  return evaluate({ identities: [], observations: [], artifacts: {}, reviews: [] }, [
    digest(design),
    digest([]),
    digest([]),
    digest([]),
  ])
}
try {
  process.stdout.write(JSON.stringify(await run(process.argv.slice(2))) + "\n")
} catch (error) {
  process.stderr.write((error.constructor === Error ? error.message : "invalid pilot data") + "\n")
  process.exitCode = 1
}
