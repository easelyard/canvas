---
name: canvas-automation
description: Use Canvas Automation to resume work across devices, coordinate terminals, edit notes, and deliver or restore a canvas layout with explicit control.
---

# Canvas Automation

Commands below follow `canvas automation`. Use `--help` on any group or command for exact arguments.

## Find the work

Use the session supplied for this task. To start your own, run `canvas automation start --name "Review"` and keep its output as CANVAS_AUTOMATION_SESSION or pass it with `--session`. Check `status` for current control and grants, and `capabilities` for policy. A grant permits an action. A takeover starts control and can be revoked.

Use `topology` for machines and runtimes, `terminals ls` for live terminal IDs and `canvases ls` for layouts. Pass IDs to commands. Names and paths can change or collide. A terminal keeps its `cvt_` ID while its native tab exists, including while offline. After closure, list terminals again and confirm the new target.

- `presence` reports visible views. A device can have several. An activeAt of zero means visible without an interaction.
- For retained work, `devices ls` and `devices show DEVICE` summarize recent time windows. Use `devices history DEVICE` for individual visits and its next cursor with `--before`.
- A restricted entry hides a visit. An earlier visible card may be stale. Disabled history, no retained activity and denied access are different outcomes. Resolve ambiguity before taking control.

## Work and hand back

- Use `terminals create --alongside TERMINAL --name Tests` for another terminal in the same native space, or `terminals create --runtime RUNTIME --new-space Project` for a new space on a `cvu_` runtime. Add `--manage` to request control permission for the new terminal. Creating a terminal leaves canvas layouts unchanged. In nested terminals, select the caller with `--origin-runtime hc` or `--origin-runtime herdr`.
- If Human only blocks takeover, ask the user to end it or restore the maximized or picture-in-picture card before retrying.
- Inspect a terminal with `terminals read ID`. Use `terminals take ID` before input. Keep the session's originating terminal available. `terminals send` submits text with Enter. Check results with read or wait. After a timeout, read before retrying. Release promptly with `terminals release ID`.
- Use `terminals upload ID FILE...` for a held terminal on another connection. To return files, run `canvas automation upload FILE...` inside that terminal without a session ID. Both print inbox paths in order (`--json` optional). On the same connection read directly.
- Composer can hold private unsent notes. Reading requires Composer and terminal read access. Editing requires Composer access and terminal control. Append adds a separate section without submitting input. Preserve existing sections and attachment tokens.
- For a new workspace use `canvases create --name Review --manage`, then `canvases take ID`. Management applies to the new object for this session. The canvas takeover covers layout only. Cards retain their own permissions.
- Use `notes create --canvas ID --manage --text '- [ ] Review'` for a task. Read the latest version before checking a one-based line or replacing a unique match. Take the note for a full rewrite. On conflict re-read and reconcile the change.
- Place an object once per canvas with `canvases add CANVAS OBJECT` and arrange it with `canvases layout CANVAS --cards JSON`; a held terminal keeps its size until released. Check coordinates with `canvases show ID --svg` and inspect the resulting layout. The SVG shows geometry only. Preserve the user's active work area.
- Release each held object with its group's release command. A recent layout or note edit may still be undone after release. Check for skipped changes. End sessions you started with `end` after handoff. Report the resulting IDs and any unfinished work.
