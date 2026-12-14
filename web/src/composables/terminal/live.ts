// A window's live stream as this browser sees it, and the requests that change it. Whether a
// window is streamed is the server's to say, to every browser on the window; like capture state
// and recording, it arrives on the window's channel and is kept here by window.
import { shallowReactive } from 'vue'
import {
  livePageUrl,
  type LiveDescriptor,
  type LiveServerSummary,
  type LiveStop,
  type LiveStreamSummary,
} from '../../../../shared/live.ts'
import { ApiError, api, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'

const lives = shallowReactive(new Map<string, LiveDescriptor>())
const key = (runtimeId: string, windowId: string) => `${runtimeId}/${windowId}`

export const windowLive = (runtimeId: string, windowId: string) =>
  lives.get(key(runtimeId, windowId))

const isDescriptor = (value: unknown): value is LiveDescriptor => {
  const live = value as LiveDescriptor
  return (
    !!live &&
    typeof live === 'object' &&
    typeof live.serverId === 'string' &&
    typeof live.url === 'string' &&
    !!livePageUrl(live.url) &&
    Number.isFinite(live.startedAt)
  )
}

export function receiveLive(
  runtimeId: string,
  windowId: string,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'live') return false
  if (message.live === null) lives.delete(key(runtimeId, windowId))
  else if (isDescriptor(message.live)) lives.set(key(runtimeId, windowId), message.live)
  return true
}
/** A window that is gone, or every window of a connection, streams nothing any more. */
export function removeLives(runtimeId: string, windowId?: string) {
  if (windowId !== undefined) return void lives.delete(key(runtimeId, windowId))
  for (const entry of [...lives.keys()]) if (entry.startsWith(runtimeId + '/')) lives.delete(entry)
}
/** Another account or instance: none of these windows are its. */
export function clearLives() {
  lives.clear()
}

export type LiveAction = { action: 'start'; server: string; stream?: string } | { action: 'stop' }

/** Asks the server to start or stop streaming a window. */
export function streamWindow(
  window: { runtimeId: string; spaceId: string; windowId: string },
  request: LiveAction,
) {
  const path = `/api/runtimes/${segment(window.runtimeId)}/spaces/${segment(window.spaceId)}/windows/${segment(window.windowId)}/live`
  return api<LiveDescriptor | LiveStop>(path, { method: 'POST', body: JSON.stringify(request) })
}

// The server a person last chose: every dialog of this page opens on the same one.
let preferred = ''
export const preferredLiveServer = () => preferred
export const preferLiveServer = (id: string) => (preferred = id)

// The servers Canvas streams to, and the streams of one account, as the live dialog asks of them.

export const liveServers = () => api<{ servers: LiveServerSummary[] }>('/api/live/servers')
export const liveAddServer = (url: string) =>
  api<{ server: LiveServerSummary }>('/api/live/servers', {
    method: 'POST',
    body: JSON.stringify({ url }),
  })
export const liveRemoveServer = (id: string) =>
  api<{ ok: true }>(`/api/live/servers/${segment(id)}`, { method: 'DELETE' })
/** The page its owner visits to claim the credential Canvas made for a server. */
export const liveAuthorize = (id: string) =>
  api<{ url: string }>(`/api/live/servers/${segment(id)}/authorize`, { method: 'POST' })
/** Another credential for a server, with the page its owner visits to claim it. */
export const liveResetServer = (id: string) =>
  api<{ url: string }>(`/api/live/servers/${segment(id)}/reset`, { method: 'POST' })
export const liveAuthorization = (id: string) =>
  api<{ state: 'authorized' | 'pending' }>(`/api/live/servers/${segment(id)}/authorization`)
export const liveStreamList = (id: string, prefix = '') =>
  api<{ streams: LiveStreamSummary[] }>(
    `/api/live/servers/${segment(id)}/streams?prefix=${encodeURIComponent(prefix)}`,
  )
/** Whether a server refused a call because it does not accept Canvas's credential. */
export const liveUnauthorized = (reason: unknown) =>
  reason instanceof ApiError && reason.status === 401

/** Why the server refused, by its code, in this browser's language. */
const refusals: Record<string, string> = {
  'live-active': 'terminal.live.active',
  'live-unavailable': 'terminal.live.unavailable',
  'live-unauthorized': 'terminal.live.unauthorized',
  'live-server-unknown': 'terminal.live.serverInvalid',
  'live-server-invalid': 'terminal.live.serverInvalid',
  'live-server-busy': 'terminal.live.busy',
  'live-refused': 'terminal.live.refused',
  'recording-active': 'terminal.live.recorded',
}
/** A refused request, said in this browser's language where the server names why. */
export function liveFailure(reason: unknown) {
  const code = reason instanceof ApiError && (reason.body as { code?: string } | undefined)?.code
  return code && refusals[code] ? new Error(t(refusals[code])) : reason
}
