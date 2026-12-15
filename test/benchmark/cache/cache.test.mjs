import test from "node:test"
import assert from "node:assert/strict"
import { createCache } from "./cache.mjs"

test("loads once", async () => {
  let calls = 0
  const cache = createCache(() => ++calls)
  assert.deepEqual(await Promise.all([cache.get("x"), cache.get("x")]), [1, 1])
  assert.equal(await cache.get("x"), 1)
  assert.equal(calls, 1)
})
