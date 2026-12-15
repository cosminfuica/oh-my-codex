export function createCache(load) {
  const values = new Map(), pending = new Map()
  return {
    async get(key) {
      if (values.get(key)) return values.get(key)
      if (!pending.has(key)) {
        const job = Promise.resolve(load(key)).then(value => {
          values.set(key, value)
          pending.delete(key)
          return value
        })
        pending.set(key, job)
      }
      return pending.get(key)
    },
    invalidate(key) { values.delete(key) },
    clear() { values.clear() },
  }
}
