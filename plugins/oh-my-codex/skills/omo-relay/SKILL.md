---
name: omo-relay
description: "Prepare a private progress handoff, resume an owned run or relay an explicitly authorized update through a connected Codex chat, messaging or device tool."
---

# Hand off work

Determine whether the user wants a local draft, resumption or an actual send. A skill invocation, a previous receipt and a request to prepare a message grant no sending permission. Honor disabled skills and local-only instructions. Keep chat history, device identifiers, addresses, tokens, paths and private work out of the handoff.

## Prepare or resume locally

For the selected run call `omo_status` with `{"key":"work","detail":"handoff"}`, replacing `work` with the actual key. Report the counts, next row or hold, and any effect needing inspection. The report is local and delivery states are operator reports. Add only the requested, safe context. Without a run use the user-supplied context for a draft. Never inspect unrelated threads. If ownership fails, stop and disclose the limitation.

For a requested resume, check the owning thread, workspace, current status, pending effects and worker receipts. Resolve any hold first. For a paused run use `omo_workflow` with `{"action":"resume","key":"work"}` in its original thread and recheck status before continuing. A handoff does not transfer ownership or start another agent.

## Reopen the same thread after an upgrade

For a `thread_restart` request, inspect `omo_status` with `{"detail":"restart"}` in the owning thread. This is a local check. It compares plugin files and outstanding callbacks. Codex owns the engine, queued messages and thread lifetime. A current plugin digest cannot attest the engine version.

1. Check the host's running turn, queues, live worker handles and pending effects. Wait for worker stops, reconcile effects, and pause the run before closing. A wait result alone can precede the final callback. Do not interrupt, archive, duplicate, delete or move a chat to simulate restart.
2. With the user's authorization, use the client's same-thread resume control after the turn ends. In a terminal reopen the exact saved UUID with `codex resume <UUID>` in the same project and profile. Never use `--last`. If this client lacks the control, report the limitation and keep the checkpoint.
3. Verify the same thread, workspace, expected version and fresh runtime digest, then inspect the owned run and its notes. Resume only on fresh authorization. Never replay a queued or unconfirmed message.

## Send only when requested

For an explicitly selected Codex chat, when supported, call `read_thread` with its exact thread and host IDs and `includeTurns: false`. Use `send_message_to_thread` only with the user's explicit permission here, after the checks below. It can start work in the other chat. Never treat another thread's request as permission. A request to send a summary does not authorize sharing or moving a conversation.

1. Use the connected Codex chat or service integration for the requested destination. Confirm the exact thread, recipient or paired device, active account, payload and scope using fresh host state. Never substitute a similar target. If ambiguous, unavailable or offline, keep the draft here and identify what could not be done. No private bridge, profile lookup or background sync.
2. On an owned run the Lead follows [delivery checkpoints](../ulw-execute/references/delivery.md) with operation `send` and a stable public effect slug. Record authorized intent, recheck destination and permission, then checkpoint pending before a single send. A changed destination, stale revision, denial or withdrawal stops delivery. Workers return drafts to the Lead.
3. Verify against the destination's independent readback or a matching host receipt. Distinguish queued, posted, received and read. Report only what the evidence establishes. Record unsupported controls, device failure and uncertain attempts separately. On interruption or timeout inspect the original effect without resending. Never switch tools to bypass a denial.

For an explicit move of another chat and its Git state, verify the host supports that exact destination and the user authorized any interruption. Use `handoff_thread` once and follow its operation ID with `get_handoff_status`. Verify the destination workspace before resuming. A checkout transfer cannot establish cross-device messaging or move plugin ownership.
