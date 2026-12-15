import { languageRequest } from "../../../lib/language.mjs"

const [action, file, line, column, newName] = process.argv.slice(2)
try {
  const result = await languageRequest(process.cwd(), { action, file, line, column, newName })
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
