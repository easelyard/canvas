import { computed, ref, shallowRef, watch } from 'vue'
import type { BuildInfo } from '../../../../shared/build-info.ts'
import {
  isCanvasSession,
  normalizeApiBase,
  resolveApiUrl,
} from '../../utils/instances/instance-url.ts'

const PROBE_DELAY_MS = 450

export async function probeInstance(
  base: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<BuildInfo> {
  const response = await request(resolveApiUrl(normalizeApiBase(base), '/api/session'), {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  })
  if (!response.ok) throw new Error('instances.probeFailed')
  const value: unknown = await response.json()
  if (!isCanvasSession(value)) throw new Error('instances.probeFailed')
  return value.server
}

/**
 * Asks the server at the address typed so far for its build. The address is `ready` once its own
 * server has answered; a `known` one, which an instance already has, is ready without asking.
 */
export function useInstanceProbe(address: () => string, known?: string) {
  /** The address as a server base, or nothing while it is not one. */
  const base = computed(() => {
    try {
      return normalizeApiBase(address())
    } catch {
      return ''
    }
  })
  const build = shallowRef<BuildInfo>()
  const pending = ref(false)
  const failed = ref(false)
  const attempt = ref(0)
  watch(
    [base, attempt],
    ([asked], _previous, onCleanup) => {
      build.value = undefined
      failed.value = false
      pending.value = !!asked && asked !== known
      if (!pending.value) return
      const request = new AbortController()
      const { signal } = request
      const timer = setTimeout(async () => {
        try {
          const answer = await probeInstance(
            asked,
            AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          )
          if (!signal.aborted) build.value = answer
        } catch {
          if (!signal.aborted) failed.value = true
        } finally {
          if (!signal.aborted) pending.value = false
        }
      }, PROBE_DELAY_MS)
      onCleanup(() => {
        clearTimeout(timer)
        request.abort()
      })
    },
    { immediate: true, flush: 'sync' },
  )
  const ready = computed(() => !!build.value || (!!base.value && base.value === known))
  const retry = () => {
    attempt.value++
  }
  return { base, build, pending, failed, ready, retry }
}
