import { isCompletionToken, sameCompletion } from '../../../../shared/completion.ts'
import type { CanvasNotification } from '../../../../shared/notification.ts'
import { aggregateStatus } from '../../../../shared/status.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'
import { isReachable } from '../workspace/runtime-status.ts'

/** How a completion toast is timed: automatically with the page in front, always long, or off. */
export type DoneToastPreference = 'auto' | 'long' | 'off'

export const DONE_TOAST_SHORT_MS = 5_000
export const DONE_TOAST_LONG_MS = 15_000

/** How long a completion toast stays, or undefined when it is not shown. */
export function doneToastDuration(
  preference: DoneToastPreference,
  foreground: boolean,
): number | undefined {
  if (preference === 'off') return undefined
  if (preference === 'long') return DONE_TOAST_LONG_MS
  return foreground ? DONE_TOAST_SHORT_MS : DONE_TOAST_LONG_MS
}

export function isCanvasNotification(value: unknown): value is CanvasNotification {
  if (!value || typeof value !== 'object') return false
  const event = value as CanvasNotification
  return (
    typeof event.id === 'string' &&
    typeof event.connectionId === 'string' &&
    (event.title === undefined || typeof event.title === 'string') &&
    ['attention', 'done', 'update', 'custom', 'asset', 'session', 'failure'].includes(event.kind) &&
    (event.completion === undefined || isCompletionToken(event.completion)) &&
    (event.failure === undefined || event.failure === 'recording' || event.failure === 'live') &&
    ['body', 'agent', 'terminalId', 'paneId', 'assetId', 'sessionId', 'runtimeId'].every((key) => {
      const field = event[key as keyof CanvasNotification]
      return field === undefined || typeof field === 'string'
    })
  )
}

/** A notice Canvas raises about something that happened, not about a pane's state. */
export const isNotice = (event: CanvasNotification) =>
  event.kind === 'asset' || event.kind === 'session' || event.kind === 'failure'

/** An agent changed its status, which the windows listed show too. */
export const isAgentStatus = (event: CanvasNotification) =>
  event.kind === 'attention' || event.kind === 'done'

function notificationLocation(event: CanvasNotification, topology: readonly RuntimeSnapshot[]) {
  const runtime = topology.find((runtime) => runtime.id === event.runtimeId)
  if (!runtime) return
  for (const space of runtime.spaces)
    for (const window of space.terminals) {
      const pane = event.paneId ? window.panes.find((pane) => pane.id === event.paneId) : undefined
      if (event.terminalId === window.id && (!event.paneId || pane))
        return { runtime, space, window, pane }
    }
}

export function notificationTarget(
  event: CanvasNotification,
  topology: readonly RuntimeSnapshot[],
) {
  const target = notificationLocation(event, topology)
  return isReachable(target?.runtime) ? target : undefined
}

/** Read acknowledgements retain Done; a newer task invalidates its notification. A fact Canvas
 *  raised stays what happened, whatever any window shows now. */
export function notificationPresent(
  event: CanvasNotification,
  topology: readonly RuntimeSnapshot[],
): boolean {
  if (isNotice(event)) return true
  if (event.origin === 'program') return !!notificationLocation(event, topology)
  const runtime = topology.find((runtime) => runtime.id === event.runtimeId)
  return (
    !!runtime &&
    (!isReachable(runtime) ||
      (event.kind === 'done'
        ? notificationCurrent(event, topology)
        : !!notificationLocation(event, topology)))
  )
}

/**
 * Whether a shown notice still stands. An agent asking for attention does while its pane still
 * asks; a completion, or a notice a program sent, does while its pane is there.
 */
export function notificationStands(
  event: CanvasNotification,
  topology: readonly RuntimeSnapshot[],
): boolean {
  return (
    notificationPresent(event, topology) &&
    (event.kind !== 'attention' || notificationCurrent(event, topology))
  )
}

type Masked = (terminalId: string) => boolean

/** The statuses of each window online that is not masked, pane by pane. */
const windowStatuses = (topology: readonly RuntimeSnapshot[], masked?: Masked) =>
  topology
    .filter(isReachable)
    .flatMap((runtime) => runtime.spaces.flatMap((space) => space.terminals))
    .filter((window) => !masked?.(window.id))
    .map((window) =>
      window.panes.length ? window.panes.map((pane) => pane.status) : [window.status],
    )

/** How many windows have something to look at, which the app badge counts. */
export const attentionCount = (topology: readonly RuntimeSnapshot[], masked?: Masked) =>
  windowStatuses(topology, masked).filter(
    (statuses) => statuses.includes('attention') || statuses.includes('done'),
  ).length

/** The most urgent status of all, which the tab's icon shows; none while no window is listed. */
export function faviconStatus(topology: readonly RuntimeSnapshot[], masked?: Masked) {
  const statuses = windowStatuses(topology, masked).flat()
  return statuses.length ? aggregateStatus(statuses) : undefined
}

/** A completion remains the same event after its shared read state becomes Idle. */
export function notificationCurrent(
  event: CanvasNotification,
  topology: readonly RuntimeSnapshot[],
): boolean {
  const target = notificationTarget(event, topology)
  if (!target) return false
  return event.kind === 'done'
    ? !!event.completion &&
        sameCompletion(event.completion, target.pane?.completion) &&
        ['done', 'idle'].includes(target.pane?.status || '')
    : (target.pane?.status || target.window.status) === event.kind
}
