// Held-out deterministic scheduler. Run this outside each disposable project.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { resolve, join } from "node:path"
import { readFileSync } from "node:fs"
import { setImmediate } from "node:timers/promises"

const dir = resolve(process.argv[2])
const { createCache } = await import(pathToFileURL(join(dir, "cache.mjs")))
const scores = {}
async function check(name, run) {
  let timer
  try {
    await Promise.race([
      Promise.resolve().then(run),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("pending")), 2000)
      }),
    ])
    scores[name] = true
  } catch {
    scores[name] = false
  } finally {
    clearTimeout(timer)
  }
}
function harness() {
  const loads = []
  const cache = createCache((key) => {
    const job = Promise.withResolvers()
    loads.push({ ...job, key })
    return job.promise
  })
  return {
    loads,
    cache,
    get: (k) => {
      const p = cache.get(k)
      p.catch(() => {})
      return p
    },
  }
}

await check("warm hit", async () => {
  let n = 0
  const c = createCache(() => ++n)
  assert.equal(await c.get("a"), 1)
  const promise = c.get("a")
  assert.equal(typeof promise.then, "function")
  assert.equal(await promise, 1)
})
await check("coalesce", async () => {
  const { loads, get } = harness()
  const promises = Array.from({ length: 20 }, () => get(0))
  await setImmediate()
  assert.equal(loads.length, 1)
  const obj = {}
  loads[0].resolve(obj)
  assert.ok((await Promise.all(promises)).every((x) => x === obj))
})
await check("map keys", async () => {
  let calls = 0
  const cache = createCache((key) => ({ key, id: ++calls }))
  const keys = [0, false, undefined, null, Number.NaN, "__proto__", Symbol(), {}, {}, "0"]
  const values = await Promise.all(keys.map((k) => cache.get(k)))
  for (const [i, k] of keys.entries()) {
    assert.equal(values[i].key, k)
    assert.equal(await cache.get(k), values[i])
  }
  assert.equal(await cache.get(-0), values[0])
  assert.equal(calls, keys.length)
})
await check("falsy cache", async () => {
  for (const value of [false, 0, undefined, null, "", Number.NaN]) {
    let calls = 0
    const c = createCache(() => {
      calls++
      return value
    })
    assert.equal(await c.get("x"), value)
    assert.equal(await c.get("x"), value)
    assert.equal(calls, 1)
  }
})
await check("throw then retry", async () => {
  const failure = new Error("sync")
  let n = 0
  const c = createCache(() => {
    if (!n++) throw failure
    return 2
  })
  await assert.rejects(c.get("x"), (e) => e === failure)
  assert.equal(await c.get("x"), 2)
})
await check("shared rejection then retry", async () => {
  const { loads, get } = harness()
  const a = get(1),
    b = get(1),
    error = new Error("async")
  await setImmediate()
  assert.equal(loads.length, 1)
  loads[0].reject(error)
  await Promise.all([a, b].map((p) => assert.rejects(p, (e) => e === error)))
  const c = get(1)
  await setImmediate()
  assert.equal(loads.length, 2)
  loads[1].resolve("again")
  assert.equal(await c, "again")
})
for (const effect of ["clear", "invalidate"]) {
  for (const late of ["resolve", "reject"]) {
    for (const order of ["old-first", "new-first"]) {
      await check([effect, late, order].join(" "), async () => {
        const { loads, cache, get } = harness()
        const a = get("x")
        cache[effect]("x")
        const b = get("x")
        await setImmediate()
        assert.equal(loads.length, 2)
        const value = new Error("stale")
        const finishA = async () => {
          loads[0][late](value)
          if (late === "resolve") assert.equal(await a, value)
          else await assert.rejects(a, (e) => e === value)
        }
        const finishB = async () => {
          loads[1].resolve("new")
          assert.equal(await b, "new")
        }
        if (order === "new-first") await finishB()
        await finishA()
        const c = get("x")
        await setImmediate()
        assert.equal(loads.length, 2)
        if (order === "old-first") await finishB()
        assert.equal(await c, "new")
        assert.equal(await get("x"), "new")
      })
    }
  }
}
await check("clear all generations, independent invalidation", async () => {
  const { loads, get, cache } = harness()
  const reads = [get("a"), get("b")]
  cache.invalidate("a")
  reads.push(get("a"), get("b"))
  cache.clear()
  reads.push(get("a"), get("b"))
  await setImmediate()
  assert.deepEqual(
    loads.map((r) => r.key),
    ["a", "b", "a", "a", "b"],
  )
  for (const id of [4, 2, 3, 1, 0]) {
    loads[id].resolve(id)
    await setImmediate()
  }
  assert.deepEqual(await Promise.all(reads), [0, 1, 2, 1, 3, 4])
  assert.equal(await get("b"), 4)
  assert.equal(await get("a"), 3)
})
await check("invalidate then old success without replacement", async () => {
  const { loads, get, cache } = harness()
  const p = get("a")
  await setImmediate()
  cache.invalidate("a")
  loads[0].resolve(1)
  await p
  const q = get("a")
  await setImmediate()
  assert.equal(loads.length, 2)
  loads[1].resolve(2)
  assert.equal(await q, 2)
})
await check("unchanged replay", () => {
  assert.deepEqual(
    readFileSync(join(dir, "replay.mjs")),
    readFileSync(new URL("./cache/replay.mjs", import.meta.url)),
  )
  const text = execFileSync(process.execPath, ["replay.mjs"], { cwd: dir, timeout: 1500, encoding: "utf8" })
  assert.deepEqual(JSON.parse(text), { first: "old", second: "new", cached: "new", calls: 2 })
})
await check("project tests", () => execFileSync(process.execPath, ["--test"], { cwd: dir, timeout: 1800 }))
console.log(
  JSON.stringify({
    passed: Object.values(scores).filter(Boolean).length,
    total: Object.keys(scores).length,
    failed: Object.keys(scores).filter((k) => !scores[k]),
  }),
)
if (!Object.values(scores).every(Boolean)) process.exitCode = 1
