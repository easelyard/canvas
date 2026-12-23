// A Feature's list a page at a time, as the Assets timeline and the Automation page's sessions are:
// the page a browser asks for, read again whenever the list changes, and how many rows it shows.
import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { defaultPageSize, pageSizes, type Page } from '../../../../shared/paging.ts'
import { api } from '../../api/api.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { useApiResource } from '../api-resource.ts'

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
  /** The page shown, and the question that asks for just that page. */
  let shown: { question: string; page: Page<T> } | undefined
  const version = () => `${workspace.state?.instanceId}/${revision()}?`
  return useApiResource(
    () => {
      const asked = params()
      return asked && workspace.state ? version() + asked : undefined
    },
    async (signal) => {
      const asked = params()!
      const asking = version()
      if (shown?.question === asking + asked) return shown.page
      const page = await api<Page<T>>(`${path}?${asked}`, { signal })
      asked.set('page', String(page.page))
      asked.delete('focus')
      shown = { question: asking + asked, page }
      return page
    },
  )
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
