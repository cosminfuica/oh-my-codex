import { freeSlots } from "./window.mjs"

try {
  const { busy, start, end, min } = JSON.parse(process.argv[2])
  console.log(JSON.stringify(freeSlots(busy, start, end, min)))
} catch {
  console.error("invalid schedule")
  process.exitCode = 2
}
