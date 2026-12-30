import type { RuntimeSnapshot, RuntimeStatus } from '../../api/types.ts'

/** UI-level runtime status: the four server wire states plus client-side initial discovery. */
export type DisplayRuntimeStatus = 'connecting' | RuntimeStatus

/** Whether the runtime answers now, so that what it lists is live and can be acted on. */
export const isReachable = (runtime?: Pick<RuntimeSnapshot, 'status' | 'error'>) =>
  runtime?.status === 'online' && !runtime.error

/** Whether a runtime can be explicitly started: its connection is up, only the runtime is down. */
export const canStartRuntime = (runtime?: Pick<RuntimeSnapshot, 'status'>) =>
  runtime?.status === 'offline'

/** Whether a runtime is currently starting. */
export const isStartingRuntime = (runtime?: Pick<RuntimeSnapshot, 'status'>) =>
  runtime?.status === 'starting'

/** Canonical UI state derived from a runtime's latest snapshot. */
export function runtimeStatus(
  runtime?: Pick<RuntimeSnapshot, 'status' | 'error'>,
): DisplayRuntimeStatus {
  if (!runtime) return 'connecting'
  if (runtime.status === 'disconnected') return 'disconnected'
  if (runtime.status === 'starting') return 'starting'
  if (isReachable(runtime)) return 'online'
  return 'offline'
}
