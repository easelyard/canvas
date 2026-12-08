import { isCompletionToken, sameCompletion } from '../../../../shared/completion'
import { notificationKey, type CanvasNotification } from '../../../../shared/notification'
import { aggregateStatus, type ProgramStatus } from '../../../../shared/status'
import type { SourceResource } from '../../api/types'

export function isCanvasNotification(value: unknown): value is CanvasNotification {
  if (!value || typeof value !== 'object') return false
  const event = value as CanvasNotification
  return (
    typeof event.id === 'string' &&
    typeof event.sourceId === 'string' &&
    (event.title === undefined || typeof event.title === 'string') &&
    ['attention', 'done', 'update', 'custom', 'asset', 'session', 'failure'].includes(event.kind) &&
    (event.completion === undefined || isCompletionToken(event.completion)) &&
    (event.failure === undefined || event.failure === 'recording' || event.failure === 'live') &&
    ['body', 'agent', 'spaceId', 'windowId', 'paneId', 'assetId', 'sessionId'].every((key) => {
      const field = event[key as keyof CanvasNotification]
      return field === undefined || typeof field === 'string'
    })
  )
}

/** A notice Canvas raises about something that happened, not about a pane's state. */
export const isNotice = (event: CanvasNotification) =>
  event.kind === 'asset' || event.kind === 'session' || event.kind === 'failure'

function notificationLocation(event: CanvasNotification, resources: readonly SourceResource[]) {
  const source = resources.find((source) => source.id === event.sourceId)
  if (!source) return
  for (const space of source.spaces)
    for (const window of space.windows) {
      const pane = event.paneId ? window.panes.find((pane) => pane.id === event.paneId) : undefined
      if (event.paneId ? !!pane : event.windowId === window.id)
        return { source, space, window, pane }
    }
}

export function notificationTarget(
  event: CanvasNotification,
  resources: readonly SourceResource[],
) {
  const target = notificationLocation(event, resources)
  return target?.source.status === 'online' && !target.source.error ? target : undefined
}

/** Read acknowledgements retain Done; a newer task invalidates its notification. A fact Canvas
 *  raised stays what happened, whatever any window shows now. */
export function notificationPresent(
  event: CanvasNotification,
  resources: readonly SourceResource[],
): boolean {
  if (isNotice(event)) return true
  const source = resources.find((source) => source.id === event.sourceId)
  return (
    !!source &&
    (source.status !== 'online' ||
      !!source.error ||
      (event.kind === 'done'
        ? notificationCurrent(event, resources)
        : !!notificationLocation(event, resources)))
  )
}

/**
 * Whether a shown notice still stands. An agent asking for attention does while its pane still
 * asks; a completion, or a notice a program sent, does while its pane is there.
 */
export function notificationStands(
  event: CanvasNotification,
  resources: readonly SourceResource[],
): boolean {
  return (
    notificationPresent(event, resources) &&
    (event.kind !== 'attention' || notificationCurrent(event, resources))
  )
}

export function attentionSummary(
  resources: readonly SourceResource[],
  masked?: (sourceId: string, windowId: string) => boolean,
) {
  const windows = new Map<string, 'attention' | 'done'>()
  for (const source of resources) {
    if (source.status !== 'online' || source.error) continue
    for (const space of source.spaces)
      for (const window of space.windows) {
        if (masked?.(source.id, window.id)) continue
        const states = window.panes.length
          ? window.panes.map((pane) => pane.status)
          : [window.status]
        const status = states.includes('attention')
          ? 'attention'
          : states.includes('done')
            ? 'done'
            : undefined
        if (status) windows.set(`${source.id}/${window.id}`, status)
      }
  }
  return {
    count: windows.size,
    status: [...windows.values()].includes('attention')
      ? 'attention'
      : windows.size
        ? 'done'
        : undefined,
  } as const
}

/** Favicon reflects every native state; the badge only counts actionable windows. */
export function faviconStatus(
  resources: readonly SourceResource[],
  masked?: (sourceId: string, windowId: string) => boolean,
): ProgramStatus | undefined {
  const statuses = resources
    .filter((source) => source.status === 'online' && !source.error)
    .flatMap((source) =>
      source.spaces.flatMap((space) =>
        space.windows
          .filter((window) => !masked?.(source.id, window.id))
          .flatMap((window) =>
            window.panes.length ? window.panes.map((pane) => pane.status) : [window.status],
          ),
      ),
    )
  return statuses.length ? aggregateStatus(statuses) : undefined
}

/**
 * The toast a notice shows in. A notice that says again exactly what its pane's toast says is the
 * same toast, which then pulses instead of stacking a copy; anything new is a toast of its own.
 */
export function notificationToastId(
  prefix: string,
  event: CanvasNotification,
  heading: string,
  body: string,
) {
  return `${prefix}${notificationKey(event)}:${event.kind}:${heading}\n${body}`
}

export { notificationKey }

/** A completion remains the same event after its shared read state becomes Idle. */
export function notificationCurrent(
  event: CanvasNotification,
  resources: readonly SourceResource[],
): boolean {
  const target = notificationTarget(event, resources)
  if (!target) return false
  return event.kind === 'done'
    ? !!event.completion &&
        sameCompletion(event.completion, target.pane?.completion) &&
        ['done', 'idle'].includes(target.pane?.status || '')
    : (target.pane?.status || target.window.status) === event.kind
}
