// A Feature's list a page at a time, as the Assets timeline and the Automation page's sessions are:
// the page a browser asks for, read again whenever the list changes, and how many rows it shows.
import { computed, shallowRef, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { defaultPageSize, pageSizes, type Page } from '../../../shared/paging'
import { api, apiContext, isCurrentApi } from '../api/api'
import { useWorkspaceStore } from '../stores/workspace'

/**
 * One page of a list at `path`, asked with `params` (none: nothing is asked) and read again when
 * `revision` moves. A focus asks once for the page that holds it; once answered, the page shown is
 * what the list keeps asking for.
 */
export function usePagedList<T>(
  path: string,
  params: () => URLSearchParams | undefined,
  revision: () => unknown,
) {
  const workspace = useWorkspaceStore()
  const result = shallowRef<Page<T>>()
  const key = (asked: URLSearchParams) =>
    JSON.stringify([asked.toString(), workspace.state?.instanceId, revision()])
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
      }
      if (!workspace.state || !asked || current === answered) return
      const context = apiContext()
      // A page that cannot be read keeps the last one shown; the next change asks again.
      const page = await api<Page<T>>(`${path}?${asked}`, undefined, context).catch(() => undefined)
      if (!page || request !== latest || !isCurrentApi(context)) return
      result.value = page
      const shown = new URLSearchParams(asked)
      shown.set('page', String(page.page))
      shown.delete('focus')
      answered = key(shown)
    },
    { immediate: true },
  )
  return { result }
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
