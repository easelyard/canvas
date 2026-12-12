import type { CompletionToken } from './completion.ts'
export type NotificationKind =
  | 'attention'
  | 'done'
  | 'update'
  | 'custom'
  /** An Asset arrived: from a terminal, a saved recording, a scan or the CLI. */
  | 'asset'
  /** An automation session began. */
  | 'session'
  /** A recording or a live stream failed with no browser asking. */
  | 'failure'

/** A live herdr event; presentation and permission choices belong to the browser. */
export interface NativeNotification {
  kind: NotificationKind
  /** A program in the pane asked for it (OSC 9/777/99): it belongs to the window showing it. */
  origin?: 'program'
  /** What it says. A notice Canvas raises names its subject here and says the rest in the
   * browser's own language. */
  title?: string
  body?: string
  agent?: string
  spaceId?: string
  windowId?: string
  paneId?: string
}

export interface CanvasNotification extends NativeNotification {
  id: string
  /** The machine owning the native event. */
  connectionId: string
  /** The runtime and window that emitted it, when it came from a terminal. */
  runtimeId?: string
  completion?: CompletionToken
  /** The Asset that arrived; `title` is its name. */
  assetId?: string
  /** The automation session that began; `title` is its name. */
  sessionId?: string
  /** What failed, when nothing asked for it. */
  failure?: 'recording' | 'live'
}

/**
 * What a notice is about: the same key replaces its last notice in a browser and coalesces on a
 * slow stream. A notice Canvas raises is about the thing it names, not about a pane.
 */
export function notificationKey(
  event: Pick<
    CanvasNotification,
    'id' | 'connectionId' | 'runtimeId' | 'kind' | 'assetId' | 'sessionId' | 'paneId' | 'windowId'
  >,
) {
  if (event.kind === 'asset' && event.assetId) return `asset:${event.assetId}`
  if (event.kind === 'session' && event.sessionId) return `session:${event.sessionId}`
  // Window and pane notices are one window's wherever it lives: its runtime names it alone.
  if (event.kind === 'failure' && event.windowId && event.runtimeId)
    return `${event.runtimeId}/window/${event.windowId}`
  return event.paneId && event.runtimeId
    ? `${event.runtimeId}/pane/${event.paneId}`
    : event.windowId && event.runtimeId
      ? `${event.runtimeId}/window/${event.windowId}`
      : event.id
}
