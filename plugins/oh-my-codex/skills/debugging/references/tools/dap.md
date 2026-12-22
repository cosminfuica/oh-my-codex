Use an isolated, task-owned development process and existing authorized dependencies. Check the installed version, bind only to loopback and stop the process you started. Keep secrets out of journals, terminal captures and variable dumps.

# DAP Client (`dap.mjs`) — Drive the Debugger's Protocol, Not Its Text

**Design modeled on the `debug` tool of oh-my-pi (https://github.com/can1357/oh-my-pi, branch omp2).** Their harness proved the shape: one structured debug surface with bounded output, stop snapshots, and classified errors. This script brings the same discipline to any agent with a shell — no harness tool registration required.

Debuggers already speak the Debug Adapter Protocol (DAP), a machine-readable JSON protocol. Driving DAP beats screen-scraping a PTY for the same reason an API beats OCR: structured stops, structured variables, structured errors. **If the debugger speaks DAP, use this script instead of parsing `gdb`/`pdb` output.**

The script is at `references/scripts/dap.mjs` — zero dependencies, runs under Bun or Node.

---

## How to drive it

`dap.mjs` is a **REPL**, not a one-shot command: a debug session is long-lived, so the script runs as a persistent process reading one command per line on stdin and writing bounded text on stdout. Run it as a background shell session, send commands to its stdin, and subscribe to its output.

```
node references/scripts/dap.mjs
```

Every execution-control answer prints a single snapshot line beginning with `STOP:` — subscribe your watcher to that exact prefix so a breakpoint hit wakes you instead of you polling.

### Commands

| Command | Effect |
|---|---|
| `launch <adapter> [adapter-args... --] <program> [args...]` | Start a local stdio adapter and launch the program. With no separator the first token after the adapter names the program. |
| `attach <127.0.0.1:port>` | Connect to a listening adapter over TCP and attach |
| `break <file>:<line>` / `rmbreak <file>:<line>` | Set / remove a source breakpoint |
| `continue` / `step` / `next` / `stepin` / `stepout` / `pause` | Execution control; each prints a `STOP:` snapshot when the debuggee next stops |
| `stack [limit]` | TSV backtrace, bounded |
| `scopes` | Scopes of the top frame with their variablesReferences |
| `vars <ref>` | Variables under a variablesReference from `scopes` — refs are session-scoped; always chain `scopes` first |
| `eval <expr>` | Evaluate in the top frame |
| `threads` / `sessions` | Thread list / session state |
| `terminate` / `quit` | End the debuggee / exit the REPL |

### Output contract (what keeps your context alive)

- Tabular results are TSV with a header row.
- Hard caps: `MAX_ROWS = 100`, `MAX_OUTPUT_BYTES = 32 KB`. Overflow prints an explicit `TRUNCATED: rows dropped=N bytes dropped=M` line — never a silent cut.
- After every continue/step: `STOP: stopped reason=<why> threadId=<id> <frame> at <file>:<line>:<col>`. On debuggee exit: `EXIT: terminated`.
- Errors are one line, classified: `ERR: invalid-args | no-session | adapter-failed | unverified-breakpoint | timeout | terminated | adapter-error`. The token tells you the recovery — see the failure taxonomy in `references/methodology/02-investigate.md`.
- Every request times out after 15 s (override with `DAP_TIMEOUT_MS`) and the session stays alive.
- `DAP_DEBUG=1` logs raw protocol traffic to stderr for diagnosing a misbehaving adapter.

### Adapter quirks this client already handles

- **debugpy** requires `console: "internalConsole"` in the launch request, and withholds the `initialized` event for unrecognized `adapterID`s — the client sends both correctly. It also flushes `initialized` lazily, so the client launches first and awaits the event after.
- **lldb-dap** reports the launch response's `success` unreliably (`false` even when the process started and stopped) and reports `threadId: 0` on the entry stop. The events are the real signal; the client tolerates the response flag.

---

Supply a local executable or a `.mjs` adapter. For a Python project with debugpy installed, use `launch python -m debugpy.adapter -- example.py --verbose`. Python receives the adapter module arguments and the program receives `--verbose`. To pass a literal `--` to the program, include an explicit separator before its name. The client splits on whitespace and starts the adapter directly. Use paths without spaces. A listening adapter must use 127.0.0.1 or ::1.

## Deterministic smoke test

Run `node scripts/dap.mjs` from the installed debugging skill's `references` directory. Send the following lines, waiting for each response. This adapter returns fixed values without starting a real program.

```text
launch scripts/fixture-adapter.mjs demo.py
break demo.py:12
continue
stack
scopes
threads
terminate
quit
```
