import { ref, shallowRef, watch } from 'vue'
import { apiContext, isCurrentApi } from '../api/api.ts'

/**
 * What `read` answers, read again whenever `key` changes; no key, no answer. A newer question
 * aborts the one in flight. `failure` is why the last read failed, with the answer before it still
 * shown; `refresh` asks again.
 */
export function useApiResource<T>(
  key: () => string | undefined,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const result = shallowRef<T>()
  const pending = ref(false)
  const failure = shallowRef<unknown>()
  const attempt = ref(0)
  watch(
    [key, attempt],
    async ([asked], _previous, onCleanup) => {
      const request = new AbortController()
      const { signal } = request
      const context = apiContext()
      const current = () => !signal.aborted && isCurrentApi(context)
      onCleanup(() => request.abort())
      failure.value = undefined
      pending.value = asked !== undefined
      if (asked === undefined) {
        result.value = undefined
        return
      }
      try {
        const answer = await read(signal)
        if (current()) result.value = answer
      } catch (reason) {
        if (current()) failure.value = reason
      } finally {
        if (!signal.aborted) pending.value = false
      }
    },
    { immediate: true },
  )
  const refresh = () => {
    attempt.value++
  }
  return { result, pending, failure, refresh }
}
