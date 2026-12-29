import type { RuntimeSnapshot } from '../../api/types.ts'

/** Whether the runtime answers now, so that what it lists is live and can be acted on. */
export const isReachable = (runtime?: Pick<RuntimeSnapshot, 'status' | 'error'>) =>
  runtime?.status === 'online' && !runtime.error

/** Whether a runtime can be explicitly started: its host link is up, only the runtime is down. */
export const canStartRuntime = (runtime?: Pick<RuntimeSnapshot, 'status'>) =>
  runtime?.status === 'offline'
