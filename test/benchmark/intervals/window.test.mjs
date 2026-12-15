import { test } from "node:test"
import assert from "node:assert/strict"
import { freeSlots } from "./window.mjs"

test("one meeting", () => {
  assert.deepEqual(freeSlots([[30, 45]], 10, 70, 5), [[10, 30], [45, 70]])
})
