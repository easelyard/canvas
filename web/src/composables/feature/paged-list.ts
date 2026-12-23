// A Feature's list a page at a time, as the Assets timeline and the Automation page's sessions are:
// the page a browser asks for, read again whenever the list changes, and how many rows it shows.
import { computed, ref, shallowRef, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { defaultPageSize, pageSizes, type Page } from '../../../../shared/paging.ts'
import { api, apiContext, isCurrentApi } from '../../api/api.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'

/**
 * One page of a list at `path`, asked with `params` (none: nothing is asked) and read again when
 * `revision` moves. A focus asks once for the page that holds it; once answered, the page shown is
 * what the list keeps asking for. `pending` is a request in flight; `failure` is why the last one
 * failed, with the page before it still shown; `refresh` asks again.
 */
export function usePagedList<T>(
  path: string,
  params: () => URLSearchParams | undefined,
  revision: () => unknown,
) {
  const workspace = useWorkspaceStore()
  const result = shallowRef<Page<T>>()
  const pending = ref(false)
  const failure = shallowRef<unknown>()
  // Asking again without a change to the list: the key moves, the same question is asked.
  const tick = ref(0)
  const key = (asked: URLSearchParams) =>
    JSON.stringify([asked.toString(), workspace.state?.instanceId, revision(), tick.value])
  let latest = 0,
    answered = ''
  watch(
    () => {
      const asked = params()
      return asked ? key(asked) : ''
    },
    async (current) => {
      const asked = params(),
        request = ++latest
      if (!asked) {
        result.value = undefined
        answered = ''
        failure.value = undefined
        pending.value = false
        return
      }
      if (!workspace.state || current === answered) {
        pending.value = false
        return
      }
      pending.value = true
      failure.value = undefined
      const context = apiContext()
      try {
        // A page that cannot be read keeps the last one shown; the next change asks again.
        const page = await api<Page<T>>(`${path}?${asked}`, undefined, context)
        if (request !== latest || !isCurrentApi(context)) return
        result.value = page
        const shown = new URLSearchParams(asked)
        shown.set('page', String(page.page))
        shown.delete('focus')
        answered = key(shown)
      } catch (reason) {
        if (request === latest && isCurrentApi(context)) failure.value = reason
      } finally {
        if (request === latest) pending.value = false
      }
    },
    { immediate: true },
  )
  const refresh = () => {
    failure.value = undefined
    tick.value++
  }
  return { result, pending, failure, refresh }
}

/** How many rows a list's pages hold in this browser, kept under `key` and shared by its tabs. */
export function usePageSize(key: string) {
  const stored = useLocalStorage<number>(key, defaultPageSize, {
    listenToStorageChanges: true,
    writeDefaults: false,
  })
  return computed({
    get: () =>
      (pageSizes as readonly number[]).includes(stored.value) ? stored.value : defaultPageSize,
    set: (value: number) => (stored.value = value),
  })
}
