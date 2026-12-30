import { shallowRef } from 'vue'
import type { WindowMetadata } from '../../../../shared/window-metadata.ts'
import type { LiveWindowMetadata } from '../../utils/workspace/live-topology.ts'
import { refreshReadFocus } from './terminal-read-focus.ts'
import { type Session } from './terminal-session.ts'

/** What connected terminals know of their windows, ahead of the next listing; null once removed. */
export const liveTerminalMetadata = shallowRef<ReadonlyMap<string, LiveWindowMetadata>>(new Map())
/** When each was published, on the server's clock: a listing read later supersedes it. */
export const metadataPublishedAt = new Map<string, { runtimeId: string; at: number }>()
/** The latest time seen on the server's clock, for a removal this browser makes itself. */
let serverSeen = 0
export function sawServerTime(at: unknown): number {
  if (typeof at !== 'number' || !Number.isFinite(at)) return serverSeen
  serverSeen = Math.max(serverSeen, at)
  return at
}
/** The connections the workspace has; metadata of any other is not kept. */
export const metadataRuntimes = new Set<string>()
/** Runtimes whose latest server listing is confirmed non-online (offline/disconnected/starting). */
export const offlineRuntimes = new Set<string>()

/** Records a window's metadata from this session's connection, or forgets it without one. */
export function updateMetadata(session: Session, metadata?: WindowMetadata, at?: unknown) {
  const { runtimeId, terminalId } = session.target
  if (metadata && !metadataRuntimes.has(runtimeId)) return
  session.metadata = metadata
  const publishedAt = metadata ? sawServerTime(at) : 0
  refreshReadFocus()
  if (metadata) session.lastName = metadata.name
  const key = terminalId
  const previous = liveTerminalMetadata.value.get(key)
  if (previous === null) return
  if (metadata) metadataPublishedAt.set(key, { runtimeId, at: publishedAt })
  if (JSON.stringify(previous) === JSON.stringify(metadata)) return
  const next = new Map(liveTerminalMetadata.value)
  if (metadata) next.set(key, metadata)
  else {
    next.delete(key)
    metadataPublishedAt.delete(key)
  }
  liveTerminalMetadata.value = next
}
