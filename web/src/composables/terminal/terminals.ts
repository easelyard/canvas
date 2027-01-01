import { watch } from 'vue'
import { useDevicePixelRatio, useEventListener } from '@vueuse/core'
import type { RuntimeSnapshot } from '../../api/types.ts'
import { t } from '../../plugins/i18n.ts'
import { preventFileNavigation } from '../../utils/terminal/file-input.ts'
import { metadataAfterListing } from '../../utils/workspace/live-topology.ts'
import { isReachable } from '../../utils/workspace/runtime-status.ts'
import { clearDownloads } from '../files/downloads.ts'
import { clearWindowStates, removeWindowStates } from './window-states.ts'
import { clearDirectories } from './directories.ts'
import {
  liveTerminalMetadata,
  metadataPublishedAt,
  metadataRuntimes,
  offlineRuntimes,
  sawServerTime,
} from './terminal-metadata.ts'
import { clearReadFocus, finishTerminalReadGesture } from './terminal-read-focus.ts'
import { terminalSocketsShown } from './terminal-connection.ts'
import {
  clearClosedViews,
  disposeSession,
  forgetClosedViews,
  online,
  sessions,
  setState,
  type Session,
} from './terminal-session.ts'
import { disconnect, terminalVisibilityChanged, windowRemoved } from './terminal-stream.ts'
import { clearUrls } from './urls.ts'
import { windowPath } from './terminal-files.ts'
import { api, apiContext, apiRevision } from '../../api/api.ts'

// Every terminal of the signed-in workspace: what the rest of the app asks of them together.

/** A manual refresh also gives exhausted sessions another retry budget. */
export function retryTerminal(target: Session['target']) {
  const session = sessions.get(target.terminalId)
  if (session?.state.status === 'disconnected') session.reconnect.manual()
}

/** A fresh signal from this browser: every disconnected window makes one silent attempt. */
export function signalTerminals() {
  for (const session of sessions.values()) {
    session.reconnect.signal()
    // A queue that waited for the browser's link starts again now.
    session.uploads.next()
  }
}

export function hasLiveTerminal(terminalId: string): boolean {
  const session = sessions.get(terminalId)
  return !!session?.host?.isConnected && online(session) && !session.appShowing
}
/** The window already has a painted terminal that a new card only adopts. */
export function hasTerminalFrame(target: Session['target']): boolean {
  return !!sessions.get(target.terminalId)?.state.screenReady
}
/** Request native focus. Only the terminal stream confirms the new pane. */
export async function focusPane(terminalId: string, paneId: string) {
  const { bootId, panes } = sessions.get(terminalId)?.metadata ?? {}
  if (!panes?.some((pane) => pane.id === paneId)) throw new Error(t('terminal.unavailable'))
  await api(
    `${windowPath({ terminalId })}/pane-action`,
    {
      method: 'POST',
      body: JSON.stringify({ pane: { paneId, bootId }, command: { action: 'focus' } }),
    },
    apiContext(),
  )
}

/** The workspace's connections changed: forget the removed ones, reconnect the changed ones. */
export function retainTerminalMetadata(
  runtimeIds: readonly string[],
  changedRuntimes: readonly string[] = [],
) {
  metadataRuntimes.clear()
  for (const runtimeId of runtimeIds) metadataRuntimes.add(runtimeId)
  for (const runtimeId of [...offlineRuntimes])
    if (!metadataRuntimes.has(runtimeId) || changedRuntimes.includes(runtimeId))
      offlineRuntimes.delete(runtimeId)
  forgetClosedViews(metadataRuntimes, changedRuntimes)
  const next = new Map(liveTerminalMetadata.value)
  for (const session of sessions.values()) {
    const { runtimeId } = session.target
    const changed = changedRuntimes.includes(runtimeId)
    if (metadataRuntimes.has(runtimeId) && !changed) continue
    removeWindowStates(session.target.terminalId)
    if (changed) {
      session.selectionRevision++
      session.uploads.invalidate(t('terminal.upload.targetChanged'))
      session.reconnect.pause()
      disconnect(session)
      setState(session, { status: 'disconnected', error: undefined, retryAttempt: undefined })
    }
    session.metadata = undefined
    session.lastName = undefined
    if (session.state.status === 'closed') setState(session, { status: 'disconnected' })
    next.delete(session.target.terminalId)
    metadataPublishedAt.delete(session.target.terminalId)
  }
  if (next.size !== liveTerminalMetadata.value.size) liveTerminalMetadata.value = next
}
/** Sources were listed: metadata they have caught up with is dropped, and vanished windows close. */
export function acknowledgeTerminalMetadata(
  topology: readonly RuntimeSnapshot[],
  recovered: ReadonlySet<string>,
) {
  const current = liveTerminalMetadata.value
  for (const connection of topology) sawServerTime(connection.readAt)
  const online = new Map(
    topology.filter(isReachable).map((connection) => [connection.id, connection]),
  )
  const next = metadataAfterListing(current, metadataPublishedAt, [...online.values()])
  if (next.size !== current.size) {
    for (const key of current.keys()) if (!next.has(key)) metadataPublishedAt.delete(key)
    liveTerminalMetadata.value = next
  }
  const byRuntime = new Map(topology.map((connection) => [connection.id, connection]))
  for (const connection of topology) {
    if (isReachable(connection)) offlineRuntimes.delete(connection.id)
    else offlineRuntimes.add(connection.id)
  }
  for (const session of sessions.values()) {
    const listed = byRuntime.get(session.target.runtimeId)
    if (!listed) continue
    if (!isReachable(listed)) {
      if (session.state.status !== 'connected' && session.state.status !== 'closed') {
        disconnect(session)
        session.reconnect.offline()
        setState(session, { status: 'disconnected', error: undefined, retryAttempt: undefined })
      }
      continue
    }
    const key = session.target.terminalId
    const present = listed.spaces.some((space) =>
      space.terminals.some((window) => window.id === session.target.terminalId),
    )
    if (present) {
      if (recovered.has(listed.id)) session.reconnect.signal()
    } else if (!next.has(key)) windowRemoved(session, listed.readAt)
  }
}

/** Each workspace window observes only its own terminals, for the life of its Vue scope. */
export function useTerminalWindow(view: Window) {
  const page = view.document
  const { pixelRatio } = useDevicePixelRatio({ window: view })
  watch(pixelRatio, () => {
    for (const session of sessions.values())
      if (session.host?.ownerDocument === page) session.painter.refreshMetrics()
  })
  useEventListener(page, ['dragover', 'drop'], preventFileNavigation)
  useEventListener(view, 'online', signalTerminals)
  useEventListener(page, 'visibilitychange', () => {
    if (!page.hidden) terminalSocketsShown()
    for (const session of sessions.values()) {
      if (session.host?.ownerDocument !== page) continue
      if (page.hidden) session.touchpad.cancel()
      terminalVisibilityChanged(session)
    }
  })
  useEventListener(view, 'blur', () => {
    for (const session of sessions.values())
      if (session.host?.ownerDocument === page) {
        session.touchpad.cancel()
        session.touch.cancel()
      }
  })
  useEventListener(view, ['mouseup', 'focus'], finishTerminalReadGesture)
}
/** A session or instance ends: its terminals end with it, and nothing of them remains. */
function clearTerminals() {
  clearReadFocus()
  liveTerminalMetadata.value = new Map()
  metadataPublishedAt.clear()
  metadataRuntimes.clear()
  offlineRuntimes.clear()
  clearDownloads()
  clearDirectories()
  clearUrls()
  clearWindowStates()
  clearClosedViews()
  for (const session of sessions.values()) {
    disconnect(session)
    disposeSession(session)
  }
  sessions.clear()
}
watch(apiRevision, clearTerminals, { flush: 'sync' })
