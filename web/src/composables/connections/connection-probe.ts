import { computed } from 'vue'
import { promiseTimeout } from '@vueuse/core'
import { api, segment } from '../../api/api.ts'
import type { Connection, RuntimeSnapshot } from '../../api/types.ts'
import { t } from '../../plugins/i18n.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { runtimeVersion } from '../../utils/connections/connection-display.ts'
import { isReachable } from '../../utils/workspace/runtime-status.ts'
import { useApiResource } from '../api-resource.ts'

const PROBE_DELAY_MS = 500
type Answer = Pick<RuntimeSnapshot, 'id' | 'status' | 'serverVersion' | 'readAt' | 'error'>

/** What a runtime last answered: its version, or why there is none. */
export interface RuntimeHealth {
  state: 'connecting' | 'starting' | 'disconnected' | 'failed' | 'online'
  text: string
  title?: string
}

/**
 * Asks the runtimes of a saved connection to answer while its dialog is open and its endpoints are
 * `unchanged`. A machine that pairs is reached only through its own link, so it is not asked.
 */
export function useConnectionProbe(connection: Connection | undefined, unchanged: () => boolean) {
  const workspace = useWorkspaceStore()
  const { result, pending, failure, refresh } = useApiResource(
    () =>
      connection && connection.transport !== 'connect' && unchanged() ? connection.id : undefined,
    async (signal) => {
      await promiseTimeout(PROBE_DELAY_MS)
      signal.throwIfAborted()
      const path = `/api/connections/${segment(connection!.id)}/probe`
      return (await api<{ runtimes: Answer[] }>(path, { method: 'POST', signal })).runtimes
    },
  )

  /** A listing read after the probe replaces its answer. */
  function health(id: string): RuntimeHealth {
    const listing = workspace.listedTopology.find((item) => item.id === id)
    const answer = pending.value ? undefined : result.value?.find((item) => item.id === id)
    const current = !answer || (listing && listing.readAt > answer.readAt) ? listing : answer
    if (!current) return { state: 'connecting', text: t('app.checkingConnection') }
    if (current.status === 'starting') return { state: 'starting', text: t('app.startingRuntime') }
    if (current.status === 'disconnected')
      return { state: 'disconnected', text: t('app.connectionDisconnected') }
    if (!isReachable(current))
      return {
        state: 'failed',
        text: t('app.connectionFailed'),
        title: current.error || listing?.error,
      }
    return {
      state: 'online',
      text: runtimeVersion(current.serverVersion),
      title: current.serverVersion?.trim() || t('app.connectionVersionMissing'),
    }
  }

  /** The probe as a whole: it counts the answers, and is silent once all are in. */
  const status = computed(() => {
    if (pending.value) return { text: t('app.checkingConnection'), pending: true }
    if (failure.value) return { text: t('app.connectionProbeFailed'), failed: true, retry: true }
    const states = result.value?.map(({ id }) => health(id).state) ?? []
    const answered = states.filter((state) => state === 'online').length
    if (answered === states.length) return undefined
    if (answered)
      return { text: t('app.connectionProbePartial', { answered, total: states.length }) }
    if (states.some((state) => state === 'starting' || state === 'connecting'))
      return { text: t('app.checkingConnection'), pending: true }
    if (states.every((state) => state === 'disconnected'))
      return { text: t('app.connectionDisconnected'), retry: true }
    return { text: t('app.connectionProbeFailed'), failed: true, retry: true }
  })
  return { health, status, retry: refresh }
}
