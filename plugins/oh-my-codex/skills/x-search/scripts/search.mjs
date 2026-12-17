import { snapshot } from "../../browser/scripts/snapshot.mjs"
import { check, string } from "../../../lib/storage.mjs"

const permalink =
  /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w{1,15})\/status\/([1-9]\d{0,19})\/?(?:[?#]\S*)?$/i

snapshot("x-search", (text, query) => {
  const posts = JSON.parse(text)
  check(Array.isArray(posts), "Expected an array of supplied posts")
  const unique = new Map()
  for (const post of posts) {
    const match = typeof post?.url === "string" && permalink.exec(post.url)
    check(match, "Expected a public X post permalink")
    const [, handle, id] = match
    const published = post.published
    check(
      typeof published === "string" &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(published) &&
        Number.isFinite(Date.parse(published)) &&
        new Date(published).toISOString() === published.replace("Z", ".000Z"),
      "Expected a UTC publication time with whole seconds",
    )
    const item = {
      url: "https://x.com/" + handle.toLowerCase() + "/status/" + id,
      published,
      text: string(post.text, "post text", 25_000),
    }
    const prior = unique.get(id)
    check(
      !prior || (prior.url === item.url && prior.text === item.text && prior.published === published),
      "Conflicting copies of a post",
    )
    unique.set(id, item)
  }
  return [...unique.values()].filter((post) => post.text.toLowerCase().includes(query))
})
