export const str = (description) => ({ type: "string", description })
export const many = (description) => ({ type: "array", description, items: { type: "string" } })
export const oneOf = (...values) => ({ type: "string", enum: values })
export const bool = { type: "boolean" }
export const number = (description) => ({ type: "integer", minimum: 1, description })
export const object = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})

export function tool(name, description, properties, required, readOnlyHint = false) {
  return {
    name: "omo_" + name,
    description,
    inputSchema: object(properties, required),
    annotations: { readOnlyHint, openWorldHint: false },
  }
}
