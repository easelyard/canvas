import type { ContentFontSettings } from '../../../../shared/settings.ts'
import type { RuntimeResource } from '../../api/types.ts'
import { t } from '../../plugins/i18n.ts'
import type { FontPresentation } from '../../utils/settings/fonts.ts'
import { preventFileNavigation } from '../../utils/terminal/uploads.ts'
import { metadataAfterListing } from '../../utils/workspace/live-resources.ts'
import { clearDownloads } from '../files/downloads.ts'
import { clearWindowStates, removeWindowStates } from './window-states.ts'
import { clearDirectories } from './directories.ts'
import { disposeSession } from './terminal-create.ts'
import { focusTerminal, ownsWheel } from './terminal-keys.ts'
import {
  liveTerminalMetadata,
  metadataKey,
  metadataPublishedAt,
  metadataRuntimes,
  sawServerTime,
} from './terminal-metadata.ts'
import { setTerminalFont } from './terminal-presentation.ts'
import { clearReadFocus, finishTerminalReadGesture } from './terminal-read-focus.ts'
import {
  interactive,
  sessionKey,
  sessions,
  setState,
  windowSessions,
  type Session,
} from './terminal-session.ts'
import { disconnect, terminalVisibilityChanged, windowRemoved } from './terminal-stream.ts'
import { clearUrls } from './urls.ts'
import { windowPath } from './terminal-files.ts'
import { api, apiContext } from '../../api/api.ts'

// Every terminal of the signed-in workspace: what the rest of the app asks of them together.

export function hasLiveTerminal(runtimeId: string, windowId: string): boolean {
  return [...windowSessions(runtimeId, windowId)].some(
    (session) =>
      session.host?.isConnected &&
      session.state.status !== 'disconnected' &&
      session.state.status !== 'closed',
  )
}
/** The window already has a painted terminal that a new card only adopts. */
export function hasTerminalFrame(resource: Session['resource']): boolean {
  return !!sessions.get(sessionKey(resource))?.state.screenReady
}
/** What a terminal that has been shown remembers of a window its connection no longer lists. */
export function cachedTerminalView(runtimeId: string, windowId: string) {
  const [session] = windowSessions(runtimeId, windowId)
  return session ? { name: session.lastName } : undefined
}
/** The wheel over a focused terminal scrolls it, rather than the canvas around it. */
export function terminalConsumesWheel(event: WheelEvent): boolean {
  const target = event.target
  return (
    target instanceof Node &&
    [...sessions.values()].some(
      (session) => session.surface.contains(target) && ownsWheel(session, event),
    )
  )
}
export function focusWindow(
  runtimeId: string,
  spaceId: string,
  windowId: string,
  keyboard = false,
): boolean {
  const session = sessions.get(sessionKey({ runtimeId, spaceId, windowId }))
  if (!session?.host?.isConnected || !interactive(session)) return false
  focusTerminal(session, keyboard)
  return session.surface.contains(document.activeElement)
}
/**
 * Makes `paneId` its window's focused pane, as a press on that pane does, so that reading follows
 * it: a completion is read only in the window's focused pane. Going to an agent from elsewhere (the
 * sidebar's lists) names the pane the agent runs in, which need not be the one focused now.
 */
export async function focusPane(resource: Session['resource'], paneId: string) {
  const session = sessions.get(sessionKey(resource))
  const bootId = session?.metadata?.bootId
  if (!session || !bootId || session.state.focusedPaneId === paneId) return
  if (!session.metadata?.panes.some((pane) => pane.id === paneId)) return
  await api(
    `${windowPath(resource)}/pane-action`,
    {
      method: 'POST',
      body: JSON.stringify({ pane: { paneId, bootId }, command: { action: 'focus' } }),
    },
    apiContext(),
  ).catch(() => {})
}
/** The authenticated app loads bundled fonts before applying this presentation. */
export function setContentFont(settings: ContentFontSettings, presentation: FontPresentation) {
  setTerminalFont({ family: presentation.family, ligatures: settings.ligatures })
}

/** The workspace's connections changed: forget the removed ones, reconnect the changed ones. */
export function retainTerminalMetadata(
  runtimeIds: readonly string[],
  changedRuntimes: readonly string[] = [],
) {
  for (const runtimeId of metadataRuntimes)
    if (!runtimeIds.includes(runtimeId)) removeWindowStates(runtimeId)
  for (const runtimeId of changedRuntimes) removeWindowStates(runtimeId)
  metadataRuntimes.clear()
  for (const runtimeId of runtimeIds) metadataRuntimes.add(runtimeId)
  const next = new Map(liveTerminalMetadata.value)
  for (const session of sessions.values()) {
    const { runtimeId } = session.resource
    const changed = changedRuntimes.includes(runtimeId)
    if (metadataRuntimes.has(runtimeId) && !changed) continue
    if (changed) {
      session.selectionRevision = (session.selectionRevision || 0) + 1
      session.uploads.invalidate(t('terminal.upload.targetChanged'))
      session.reconnect.pause()
      disconnect(session)
      setState(session, {
        ...session.state,
        status: 'disconnected',
        error: undefined,
        retryAttempt: undefined,
      })
    }
    session.metadata = undefined
    session.lastName = undefined
    if (session.state.status === 'closed')
      setState(session, { ...session.state, status: 'disconnected' })
    next.delete(metadataKey(session.resource))
  }
  if (next.size !== liveTerminalMetadata.value.size) liveTerminalMetadata.value = next
}
/** Sources were listed: metadata they have caught up with is dropped, and vanished windows close. */
export function acknowledgeTerminalMetadata(resources: readonly RuntimeResource[]) {
  const current = liveTerminalMetadata.value
  for (const connection of resources) sawServerTime(connection.readAt)
  const online = new Map(
    resources
      .filter((connection) => connection.status === 'online' && !connection.error)
      .map((connection) => [connection.id, connection]),
  )
  const next = metadataAfterListing(current, metadataPublishedAt, [...online.values()])
  if (next.size !== current.size) liveTerminalMetadata.value = next
  for (const session of sessions.values()) {
    const runtime = online.get(session.resource.runtimeId)
    if (!runtime) continue
    const key = metadataKey(session.resource)
    const present = runtime.spaces.some((space) =>
      space.windows.some((window) => window.id === session.resource.windowId),
    )
    if (present) {
      if (session.state.status === 'closed' && next.get(key) !== null)
        session.reconnect.resume(true)
    } else if (!next.has(key)) windowRemoved(session, runtime.readAt)
  }
}

const visibilityChanged = () => {
  for (const session of sessions.values()) terminalVisibilityChanged(session)
}
let eventsInstalled = false
/** Page-wide listeners that every terminal shares, from the first mount until sign-out. */
export function installTerminalEvents() {
  if (eventsInstalled) return
  document.addEventListener('dragover', preventFileNavigation)
  document.addEventListener('drop', preventFileNavigation)
  document.addEventListener('visibilitychange', visibilityChanged)
  window.addEventListener('mouseup', finishTerminalReadGesture)
  window.addEventListener('focus', finishTerminalReadGesture)
  eventsInstalled = true
}
/** Sign-out: every session ends and nothing of the workspace's terminals remains. */
export function clearTerminals() {
  clearReadFocus()
  liveTerminalMetadata.value = new Map()
  metadataPublishedAt.clear()
  metadataRuntimes.clear()
  clearDownloads()
  clearDirectories()
  clearUrls()
  clearWindowStates()
  for (const session of sessions.values()) {
    disconnect(session)
    disposeSession(session)
  }
  sessions.clear()
  document.removeEventListener('dragover', preventFileNavigation)
  document.removeEventListener('drop', preventFileNavigation)
  document.removeEventListener('visibilitychange', visibilityChanged)
  window.removeEventListener('mouseup', finishTerminalReadGesture)
  window.removeEventListener('focus', finishTerminalReadGesture)
  eventsInstalled = false
}
