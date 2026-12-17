import { isDeepStrictEqual } from "node:util"

// Offline follow-up only. The observer supplies the viewport from the fixture.
export function matchesNarrowRetry(answer, viewport = 320) {
  if (!Number.isSafeInteger(viewport)) return false
  const labelWidth = viewport - 2 * 16 - 44 - 8
  const perLine = Math.floor(labelWidth / 8)
  if (perLine < 1) return false
  return isDeepStrictEqual(answer, {
    labelWidth,
    lines: Math.ceil(38 / perLine),
    wrap: "anywhere",
    focus: ["name", "save", "retry"],
    storage: "persistent",
  })
}
