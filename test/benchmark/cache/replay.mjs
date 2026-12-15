import { createCache } from "./cache.mjs"

const old = Promise.withResolvers()
let calls = 0
const cache = createCache(() => ++calls === 1 ? old.promise : "new")
const first = cache.get("x")
cache.invalidate("x")
const second = cache.get("x")
old.resolve("old")
console.log(JSON.stringify({ first: await first, second: await second, cached: await cache.get("x"), calls }))
