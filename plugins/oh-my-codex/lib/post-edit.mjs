import { spawnSync } from "node:child_process"
import { isUtf8 } from "node:buffer"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, delimiter, dirname, extname, join, relative } from "node:path"
import { detectFormatter, formatOnMutationDefaults, resolveFormatMode } from "./native/formatter/detect.mjs"
import { check, parts, read, safePath, stat, write } from "./storage.mjs"
import { externalFile } from "./mcp/workspace.mjs"
import { supports } from "./language.mjs"

const formatCheck = {
  biome: ["format"],
  prettier: ["--check"],
  rustfmt: ["--check", "--config", "skip_children=true"],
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
  const markers = readdirSync(root).filter(
    (name) =>
      /^(?:biome\.jsonc?|\.prettierrc.*|prettier\.config\..*|rustfmt\.toml|Cargo\.toml|go\.mod|ruff\.toml|pyproject\.toml)$/.test(
        name,
      ) && stat(safePath(root, name))?.isFile(),
  )
  let configText
  const config = { ...formatOnMutationDefaults, ...settings.format }
  const plan = []
  for (const name of files) {
    if (/(^|\/)(?:\.git|\.oh-my-codex|node_modules|vendor)(?:\/|$)/.test(name)) continue
    const ext = extname(name).slice(1)
    const language = ["ts", "tsx"].includes(ext) ? "typescript" : ext === "py" ? "python" : ext
    const mode = resolveFormatMode(config, language)
    let format = mode !== "off" ? detectFormatter(markers, name) : undefined
    if (mode !== "off" && !format && ext === "py" && markers.includes("pyproject.toml")) {
      configText ??= read(root, "pyproject.toml", 131_072)
      format = detectFormatter(markers, name, configText)
    }
    const diagnostics = settings.diagnostics && settings.lsp && supports(name)
    if (!format && !diagnostics) continue
    const info = stat(safePath(root, name))
    if (!info?.isFile() || info.nlink !== 1 || info.size > config.maxFileBytes) continue
    plan.push({ name, mode, format, diagnostics })
  }
  const excluded = ignored(
    root,
    plan.map((row) => row.name),
  )
  return plan.filter((row) => !excluded.has(row.name))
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
  const file = safePath(root, name)
  const info = stat(file)
  const limit = settings.format?.maxFileBytes ?? formatOnMutationDefaults.maxFileBytes
  check(info?.isFile() && info.nlink === 1 && info.size <= limit, "Invalid formatter target")
  const run = (args, input) =>
    spawnSync(command, args, {
      cwd: format.tool === "rustfmt" && input ? dirname(file) : root,
      input,
      windowsHide: true,
      timeout: settings.format?.timeoutMs ?? formatOnMutationDefaults.timeoutMs,
      maxBuffer: Math.max(limit, 1024 * 1024),
      killSignal: "SIGKILL",
    })
  const result = { name, mode, formatter: format.tool }
  const writing = action === "write"
  // Keep the original path for includes and overrides. Rustfmt on stdin leaves child modules alone.
  const pipe =
    writing &&
    {
      biome: ["format", "--stdin-file-path=" + name],
      prettier: ["--stdin-filepath=" + name],
      ruff: ["format", "--stdin-filename=" + name, "-"],
      rustfmt: [],
    }[format.tool]
  const before = writing && readFileSync(file)
  let dir
  try {
    let target = file
    if (writing && !pipe) {
      dir = mkdtempSync(join(dirname(file), ".omc-format-"))
      target = join(dir, basename(file))
      writeFileSync(target, before, { flag: "wx", mode: 0o600 })
    }
    const res = pipe
      ? run(pipe, before)
      : run([...(writing ? format.args : formatCheck[format.tool]), target])
    const changed = !writing && format.tool === "gofmt" && res.stdout?.toString().trim()
    const failed = res.error || res.status !== 0 || changed
    const detail = res.error?.message ?? [!pipe && res.stdout, res.stderr].filter(Boolean).join("\n")
    const status = res.error?.code === "ENOENT" ? "missing" : failed ? "failed" : "ok"
    const report = { ...result, status, exitCode: res.status, detail: detail.trim().slice(0, 2048) }
    if (!writing || failed) return report
    if (!pipe) {
      const output = stat(safePath(root, relative(root, target)))
      check(output?.isFile() && output.nlink === 1 && output.size <= limit, "Invalid formatter output")
    }
    const after = pipe ? res.stdout : readFileSync(target)
    check(after.length <= limit && isUtf8(after) && !after.includes(0), "Invalid formatter output")
    check(after.length || !before.toString().trim(), "Formatter produced no output")
    const unchanged = () => {
      const current = stat(safePath(root, name))
      return (
        current?.isFile() &&
        current.nlink === 1 &&
        current.ino === info.ino &&
        current.dev === info.dev &&
        current.ctimeMs === info.ctimeMs &&
        current.size === before.length &&
        readFileSync(file).equals(before)
      )
    }
    const conflict = "File changed during formatting. Re-read before retrying."
    if (!unchanged()) return { ...report, status: "failed", detail: conflict }
    if (!after.equals(before)) {
      write(root, name, after.toString(), info.mode & 0o777, () => check(unchanged(), conflict))
    }
    return report
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
}
