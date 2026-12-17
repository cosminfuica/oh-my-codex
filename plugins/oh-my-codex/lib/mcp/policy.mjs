import { parseConfig, profileRoot, settingsText } from "../config.mjs"

// Only personal settings can change these fixed integrations. Never accept
// endpoints, authorization headers, or executable paths from a repository.
export function enabled(name, profile = profileRoot()) {
  if (name === "oh_my_codex") return true
  const raw = settingsText(profile, "oh-my-codex")
  if (!raw) return true
  let settings
  try {
    settings = parseConfig(raw)
  } catch {
    throw new Error("Check your Oh My Codex profile settings before using MCP integrations")
  }
  const feature = name === "_ast_grep" ? "ast" : "remote"
  return [settings, settings?.["[native]"], settings?.["[codex]"]].every(
    (layer) => layer?.mcpServers?.[name]?.enabled !== false && layer?.oh_my_codex?.[feature] !== false,
  )
}
