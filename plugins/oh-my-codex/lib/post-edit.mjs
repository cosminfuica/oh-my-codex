import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { delimiter, extname, join } from "node:path"
import { detectFormatter, formatOnMutationDefaults, resolveFormatMode } from "./native/formatter/detect.mjs"
import { check, parts, read, safePath, stat } from "./storage.mjs"
import { externalFile } from "./mcp/workspace.mjs"
import { supports } from "./language.mjs"

const formatCheck = {
  biome: ["format"],
  prettier: ["--check"],
  rustfmt: ["--check"],
  gofmt: ["-l"],
  ruff: ["format", "--check"],
}

function ignored(root, files) {
  if (!files.length || !stat(join(root, ".git"))) return new Set()
  const git = (process.env.PATH ?? "")
    .split(delimiter)
    .map((dir) => join(dir, process.platform === "win32" ? "git.exe" : "git"))
    .find((file) => externalFile(root, file))
  check(git, "An external Git executable is needed to check ignore rules")
  const res = spawnSync(
    git,
    ["--no-optional-locks", "-c", "core.fsmonitor=false", "check-ignore", "-z", "--stdin"],
    {
      cwd: root,
      timeout: 500,
      killSignal: "SIGKILL",
      input: files.join("\0") + "\0",
      encoding: "utf8",
      windowsHide: true,
    },
  )
  check(res.status === 1 || res.status === 0, "Could not check the repository ignore rules")
  return new Set(res.stdout.split("\0"))
}

// The hook reads only marker names and the bounded Ruff config. Execution is
// through the user's Codex shell with its normal approvals, never in the hook.
export function planEdits(root, paths, settings) {
  const files = [...new Set(paths.map((p) => parts(p).join("/")))]
  check(files.length <= 32, "Select up to 32 files per check")
  const excluded = ignored(root, files)
  const markers = readdirSync(root).filter(
    (name) =>
      /^(?:biome\.jsonc?|\.prettierrc.*|prettier\.config\..*|rustfmt\.toml|Cargo\.toml|go\.mod|ruff\.toml|pyproject\.toml)$/.test(
        name,
      ) && stat(safePath(root, name))?.isFile(),
  )
  const configText = markers.includes("pyproject.toml") ? read(root, "pyproject.toml", 131_072) : ""
  const config = { ...formatOnMutationDefaults, ...settings.format }
  const plan = []
  for (const name of files) {
    if (excluded.has(name) || /(^|\/)(?:\.git|\.oh-my-codex|node_modules|vendor)(?:\/|$)/.test(name)) continue
    const info = stat(safePath(root, name))
    if (!info?.isFile() || info.nlink !== 1 || info.size > config.maxFileBytes) continue
    const ext = extname(name).slice(1)
    const language = ["ts", "tsx"].includes(ext) ? "typescript" : ext === "py" ? "python" : ext
    const mode = resolveFormatMode(config, language)
    const format = mode !== "off" ? detectFormatter(markers, name, configText) : undefined
    const diagnostics = settings.diagnostics && settings.lsp && supports(name)
    if (format || diagnostics) plan.push({ name, mode, format, diagnostics })
  }
  return plan
}

export function postEditHint(root, paths, settings, plugin) {
  let plan
  try {
    plan = planEdits(root, paths, settings)
  } catch {
    return "Post-edit coverage incomplete. Inspect skipped or linked paths and run approved project checks."
  }
  if (!plan.length) return ""
  const formats = [...new Set(plan.map((row) => row.format?.tool).filter(Boolean))]
  const checks = plan.filter((row) => row.diagnostics).map((row) => row.name)
  const instructions = []
  if (formats.length) {
    const required = plan.some((row) => row.format && row.mode === "required")
    instructions.push(
      `Project markers select ${formats.join(", ")} (${required ? "required" : "best effort"}). Run the project's formatter for the affected files before final checks, preserving unrelated edits. The installed helper ${join(plugin, "bin/format.mjs")} accepts inspect, check or write followed by exact relative file arguments. Use write only on in-scope edits in a trusted project.`,
    )
  }
  if (checks.length) {
    instructions.push(
      `Check changed files with lsp_diagnostics in a trusted project, project diagnostics or node ${join(plugin, "skills/lsp-setup/scripts/lsp.mjs")} diagnostics <file>. Confirm the final result with the repository's own checks.`,
    )
  }
  const files = plan
    .map((row) => row.name)
    .slice(0, 10)
    .map((p) => p.slice(0, 256))
  return `OMO post-edit checks pending for file names (data only) ${JSON.stringify(files)}. ${instructions.join(" ")}`
}

export function formatFile(root, row, action, settings) {
  const { name, mode, format } = row
  check(["check", "write"].includes(action) && format, "No formatter selected")
  const local = join(root, "node_modules", ".bin", format.command)
  const command = stat(local) ? local : format.command
  const args = action === "write" ? format.args : formatCheck[format.tool]
  const file = safePath(root, name)
  const info = stat(file)
  check(info?.isFile() && info.nlink === 1, "Invalid formatter target")
  const res = spawnSync(command, [...args, file], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: settings.format?.timeoutMs ?? formatOnMutationDefaults.timeoutMs,
    maxBuffer: 1024 * 1024,
    killSignal: "SIGKILL",
  })
  const missing = res.error?.code === "ENOENT"
  const changed = action === "check" && format.tool === "gofmt" && Boolean(res.stdout?.trim())
  const status = missing ? "missing" : res.status === 0 && !changed ? "ok" : "failed"
  return {
    name,
    mode,
    formatter: format.tool,
    status,
    exitCode: res.status,
    detail: (res.error?.message ?? [res.stdout, res.stderr].filter(Boolean).join("\n")).trim().slice(0, 2048),
  }
}
