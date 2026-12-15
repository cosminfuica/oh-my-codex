// Public API. Minutes are nonnegative safe integers.
export function freeSlots(busy, start, end, min = 1) {
  const free = []
  let cursor = start
  busy.sort((a, b) => a[0] - b[0])
  for (const [left, right] of busy) {
    if (left - cursor >= min) free.push([cursor, left])
    cursor = right
  }
  if (end - cursor > min) free.push([cursor, end])
  return free
}
