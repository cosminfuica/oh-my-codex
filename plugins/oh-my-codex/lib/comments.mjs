import { spawnSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { dirname, relative, resolve, sep } from "node:path"
import { extractApplyPatchEdits } from "./native/comment-checker/apply-patch-edits.mjs"
import { externalFile } from "./mcp/workspace.mjs"
import { editStamp } from "./rules.mjs"
import { safePath, stat } from "./storage.mjs"

function changes(event) {
  const input = event.tool_input ?? {}
  if (event.tool_name === "apply_patch") return extractApplyPatchEdits(event.tool_response, input)
  const filePath = input.file_path ?? input.filePath ?? input.path
  if (typeof filePath !== "string") return []
  return [
    {
      filePath,
      before: input.old_string ?? input.oldString ?? "",
      after: input.new_string ?? input.newString ?? input.content,
    },
  ]
}

function executable(root, path) {
  try {
    if (!externalFile(root, path)) return
    const file = realpathSync(path)
    if (stat(file)?.nlink === 1) return file
  } catch {
    /* Missing personal tool. Never search the project for a replacement. */
  }
}

// Native checker protocol: 0 means no feedback, 2 means comments on stderr.
// Do not insert the checker's whole prompt or untrusted source into context.
// Limit synchronous work to part of the five-second PostToolUse budget.
export function commentFeedback(ctx, state, event, files, path) {
  const unavailable = state.checkerUnavailable === path
  const file = executable(ctx.root, path)
  const disable = () => {
    state.checkerUnavailable = path
    if (unavailable) return ""
    return "Configured comment-checker unavailable. Check your personal binary setting. Built-in patch warnings remain active."
  }
  if (!file) return disable()
  if (JSON.stringify(event.tool_input ?? {}).length > 262_144) {
    return "Comment check incomplete. Review the large edit directly."
  }
  const feedback = []
  const reported = new Set(state.commentReports)
  const deadline = Date.now() + 1200
  for (const { filePath, before, after } of changes(event)) {
    const name = relative(ctx.root, resolve(ctx.root, filePath)).split(sep).join("/")
    if (!files.includes(name) || typeof after !== "string" || !after.trim()) continue
    const key = editStamp(ctx.root, name)
    if (!key || reported.has(key)) continue
    let target
    try {
      target = safePath(ctx.root, name)
    } catch {
      continue
    }
    const info = stat(target)
    if (!info?.isFile() || info.nlink !== 1) continue
    const input = JSON.stringify({
      session_id: ctx.session,
      tool_name: event.tool_name.toLowerCase(),
      transcript_path: "",
      cwd: ctx.root,
      hook_event_name: "PostToolUse",
      tool_input: {
        file_path: target,
        old_string: typeof before === "string" ? before : "",
        new_string: after,
      },
      tool_response: { content: [], isError: false },
    })
    const timeout = deadline - Date.now()
    if (timeout <= 0 || Buffer.byteLength(input) > 262_144) {
      feedback.push("Comment check incomplete. Review the remaining changes directly.")
      break
    }
    const result = spawnSync(file, ["check"], {
      input,
      encoding: "utf8",
      cwd: dirname(file),
      timeout,
      env: { SystemRoot: process.env.SystemRoot },
      windowsHide: true,
      maxBuffer: 65_536,
      killSignal: "SIGKILL",
    })
    if (result.error || ![0, 2].includes(result.status) || (result.status === 2 && !result.stderr?.trim())) {
      feedback.push(disable())
      break
    }
    delete state.checkerUnavailable
    if (result.status === 2) {
      reported.add(key)
      const lines = [...result.stderr.matchAll(/<comment line-number="(\d+)"/g)]
        .map((m) => Number(m[1]))
        .slice(0, 20)
      feedback.push(
        "comment-checker found issues in " +
          JSON.stringify(name) +
          (lines.length ? " at added-text lines " + lines.join(", ") : "") +
          ". Inspect the diff. Preserve existing comments, necessary explanations, behavior specifications and directives. Remove redundant new comments.",
      )
    }
  }
  state.commentReports = [...reported].slice(-128)
  return feedback.join("\n")
}
