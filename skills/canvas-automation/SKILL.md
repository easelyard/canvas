---
name: canvas-automation
description: Use Canvas Automation to resume work across devices, coordinate terminals, edit notes and hand over or restore a canvas layout.
---

# Canvas Automation

Commands below follow `canvas automation`; add `--help` to any group or command for exact arguments.

## Find the work

Use the session supplied for this task. To start your own, run `canvas automation start --name "Review"`; keep its output as `CANVAS_AUTOMATION_SESSION` or pass it with `--session`. `status` shows current control and grants; `capabilities` shows policy. A grant permits an action. A takeover starts control and can be revoked.

`topology` lists machines and runtimes, `terminals ls` live terminal IDs and `canvases ls` layouts. Pass IDs to commands; names and paths can change or collide. A terminal keeps its `cvt_` ID while its native tab exists, including while offline. After it closes, list terminals again and confirm the new target.

- `presence` lists visible views; a device can have several. `activeAt` of zero means visible without an interaction.
- `devices ls` and `devices show DEVICE` summarize recent time windows. `devices history DEVICE` lists individual visits; pass its next cursor to `--before`.
- A restricted entry hides a visit, and an earlier visible card may be stale. Disabled history, no retained activity and denied access are distinct outcomes. Resolve ambiguity before taking control.

## Work and hand back

- `terminals create --alongside TERMINAL --name Tests` opens another terminal in the same native space; `terminals create --runtime RUNTIME --new-space Project` opens a new space on a `cvu_` runtime. Add `--manage` to request control permission for the new terminal. Creating a terminal leaves canvas layouts unchanged. In nested terminals, select the caller with `--origin-runtime hc` or `--origin-runtime herdr`.
- When Human only blocks a takeover, ask the user to end it or restore the maximized or picture-in-picture card, then retry.
- Inspect a terminal with `terminals read ID`; take it with `terminals take ID` before input. Keep the session's originating terminal available. `terminals send` submits text with Enter. Check results with read or wait; after a timeout, read before retrying. Release promptly with `terminals release ID`.
- Use `terminals upload ID FILE...` for a held terminal on another connection. To return files, run `canvas automation upload FILE...` inside that terminal without a session ID. Both print inbox paths in order (`--json` for JSON). On the same connection, read the file directly.
- Composer can hold private unsent notes. Reading needs Composer and terminal read access; editing needs Composer access and terminal control. Append adds a separate section without submitting input. Preserve existing sections and attachment tokens.
- For a new workspace, run `canvases create --name Review --manage`, then `canvases take ID`. Management applies to the new object for this session. The canvas takeover covers layout only; cards keep their own permissions.
- `notes create --canvas ID --manage --text '- [ ] Review'` creates a task. Read the latest version before checking a one-based line or replacing a unique match. Take the note for a full rewrite. On conflict, re-read and reconcile.
- Place an object once per canvas with `canvases add CANVAS OBJECT`, and arrange it with `canvases layout CANVAS --cards JSON`; a held terminal keeps its size until released. Check coordinates with `canvases show ID --svg` and inspect the result. The SVG shows geometry only. Preserve the user's active work area.
- Release each held object with its group's release command. A recent layout or note edit may still be undone after release; check for skipped changes. End sessions you started with `end` after handoff. Report the resulting IDs and any unfinished work.
