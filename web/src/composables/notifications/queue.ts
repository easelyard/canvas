import { onScopeDispose, watch } from 'vue'
import { sameCompletion } from '../../../../shared/completion.ts'
import { notificationKey, type CanvasNotification } from '../../../../shared/notification.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'
import {
  isAgentStatus,
  isCanvasNotification,
  isNotice,
  notificationCurrent,
  notificationStands,
} from '../../utils/notifications/notification-model.ts'
import { samePane, type PaneFocus } from '../../utils/workspace/completion-focus.ts'
import { isReachable } from '../../utils/workspace/runtime-status.ts'

/** How long an agent must stay done: a tool boundary can look completed for a moment. */
const STABLE_MS = 1000
/** How long a notice waits for the windows listed to show what it says. */
const UNMATCHED_MS = 3000

interface Arrival {
  event: CanvasNotification
  /** The completed pane, when it is the one being read: the notice ends as reading moves on. */
  readAt?: PaneFocus
}
interface Pending extends Arrival {
  expires: number
  /** When it is shown, once the windows listed say the same. */
  due?: number
}
export interface Notice extends Arrival {
  /** The question of a pane being read already: nobody is told. */
  attended: boolean
}
interface Shown extends Notice {
  dismissed: boolean
}

/**
 * Decides which notifications are shown, and for how long. What Canvas or a program says is shown
 * as it comes. An agent's status waits until the windows listed agree with it, and is withdrawn
 * once they no longer do.
 */
export function useNotificationQueue(options: {
  topology(): readonly RuntimeSnapshot[]
  /** The pane being read. */
  focus(): PaneFocus | undefined
  /** Whether this page may show anything. */
  active(): boolean
  /** Whether this browser wants to hear of it. */
  allowed(event: CanvasNotification): boolean
  /** `valid` says whether the notice may still make a sound or reach the system. */
  show(notice: Notice, valid: () => boolean): void
  remove(event: CanvasNotification): void
}) {
  const { topology, focus, active, allowed } = options
  const shown = new Map<string, Shown>()
  const pending = new Map<string, Pending>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function isRead(event: CanvasNotification) {
    const pane = focus()
    return (
      !!pane &&
      pane.terminalId === event.terminalId &&
      (!event.paneId || pane.paneId === event.paneId)
    )
  }
  /** It says what its window shows now, and is not being read. */
  function calls(notice: Shown) {
    return (
      active() &&
      !notice.dismissed &&
      notificationCurrent(notice.event, topology()) &&
      (notice.readAt ? samePane(notice.readAt, focus()) : !isRead(notice.event))
    )
  }
  /** A question ends with its answer; a completion stays readable while its pane is there. */
  function stands(notice: Shown) {
    return notice.event.kind === 'attention'
      ? calls(notice)
      : active() && !notice.dismissed && notificationStands(notice.event, topology())
  }

  function show({ event, readAt }: Arrival) {
    const key = notificationKey(event)
    const previous = shown.get(key)?.event
    if (
      isAgentStatus(event) &&
      previous?.kind === event.kind &&
      (event.kind !== 'done' || sameCompletion(previous.completion, event.completion))
    )
      return
    if (previous) options.remove(previous)
    const attended = event.kind === 'attention' && isRead(event)
    const notice: Shown = { event, readAt, attended, dismissed: attended }
    if (isAgentStatus(event) || event.origin === 'program') shown.set(key, notice)
    options.show(notice, () => (attended ? active() : shown.get(key) === notice && calls(notice)))
  }

  function reconcile() {
    clearTimeout(timer)
    if (!active()) return pending.clear()
    for (const [key, notice] of shown) {
      if (!notificationStands(notice.event, topology())) shown.delete(key)
      if (notice.dismissed || stands(notice)) continue
      notice.dismissed = true
      options.remove(notice.event)
    }
    const now = Date.now()
    for (const [key, item] of pending) {
      const { event, readAt } = item
      if (item.expires <= now || (readAt && !samePane(readAt, focus())) || !allowed(event))
        pending.delete(key)
      else if (notificationCurrent(event, topology())) {
        // Counted from when the windows listed agree, even if they came late.
        if (item.due === undefined) {
          item.due = now + (event.kind === 'done' ? STABLE_MS : 0)
          item.expires = now + UNMATCHED_MS
        }
        if (now < item.due) continue
        pending.delete(key)
        show(item)
      } else if (item.due !== undefined || !isOnline(event)) pending.delete(key)
    }
    if (!pending.size) return
    const next = Math.min(...[...pending.values()].map((item) => item.due ?? item.expires))
    timer = setTimeout(reconcile, next - now)
  }
  function isOnline(event: CanvasNotification) {
    return isReachable(topology().find((runtime) => runtime.id === event.runtimeId))
  }

  /** Whether it now waits for the windows listed, which are worth reading again. */
  function receive(value: unknown): boolean {
    if (!active() || !isCanvasNotification(value) || !allowed(value)) return false
    // What Canvas itself raised is shown whatever its window shows now.
    if (!isNotice(value) && !isOnline(value)) return false
    if (!isAgentStatus(value)) {
      show({ event: value })
      return false
    }
    const key = notificationKey(value)
    pending.set(key, {
      event: value,
      readAt: value.kind === 'done' && isRead(value) ? focus() : undefined,
      expires: Date.now() + UNMATCHED_MS,
    })
    reconcile()
    return pending.has(key)
  }

  watch([topology, focus, active], reconcile)
  onScopeDispose(() => clearTimeout(timer))

  return {
    receive,
    /** Whether the notice of this event id is one shown here that still stands. */
    accepts: (id: string) =>
      [...shown.values()].some((notice) => notice.event.id === id && stands(notice)),
  }
}
