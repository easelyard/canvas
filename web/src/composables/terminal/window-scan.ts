import { computed, nextTick, onScopeDispose, ref, shallowRef } from 'vue'
import type { WindowContentItem, WindowContentScan } from '../../../../shared/window-content.ts'
import { apiContext, requireCurrentApi, uuid } from '../../api/api.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { openWindowFile, scanWindow } from '../../utils/terminal/content-scan.ts'
import { presentDownload } from '../files/downloads.ts'
import { errorMessage } from '../notify.ts'
import { windowPath } from './terminal-files.ts'
import { shownScreen } from './terminal-session.ts'
import { forwardSourceUrl, presentUrl } from './urls.ts'

type Item<Kind> = Extract<WindowContentItem, { kind: Kind }>

/** The files and links on a window's screen, and opening one, for as long as its dialog shows. */
export function useWindowScan(target: { terminalId: string }, close: () => void) {
  const scanned = shallowRef<WindowContentScan>()
  const loading = ref(false)
  /** The item being opened. */
  const opening = ref('')
  /** What went wrong last, and the operation that Retry repeats. */
  const failure = shallowRef<{ message: string; retry(): void }>()
  const closed = new AbortController()
  onScopeDispose(() => closed.abort())

  function fail(reason: unknown, retry: () => void) {
    if (!closed.signal.aborted) failure.value = { message: errorMessage(reason), retry }
  }
  async function scan() {
    scanned.value = undefined
    failure.value = undefined
    loading.value = true
    try {
      scanned.value = await scanWindow(
        windowPath(target),
        () => shownScreen(target),
        apiContext(),
        closed.signal,
      )
    } catch (reason) {
      fail(reason, scan)
    } finally {
      loading.value = false
    }
  }
  async function open(item: WindowContentItem, task: () => Promise<void>) {
    if (opening.value) return
    opening.value = item.id
    failure.value = undefined
    try {
      await task()
    } catch (reason) {
      fail(reason, () => open(item, task))
    } finally {
      opening.value = ''
    }
  }
  const openFile = (item: Item<'file'>, download: boolean) =>
    open(item, async () => {
      const file = await openWindowFile(windowPath(target), item.path!, apiContext(), closed.signal)
      closed.signal.throwIfAborted()
      await presentDownload(file, download)
    })
  /** Forwards an address of the window's connection; its confirmation takes this dialog's place. */
  const openLink = (item: Item<'link'>) =>
    open(item, async () => {
      const context = apiContext()
      const runtime = useWorkspaceStore().terminalFor(target.terminalId)?.runtime
      if (!runtime) return
      const url = await forwardSourceUrl(runtime.connectionId, item.url, context, closed.signal)
      closed.signal.throwIfAborted()
      close()
      await nextTick()
      requireCurrentApi(context)
      presentUrl({ id: uuid(), ...url })
    })

  void scan()
  return {
    scanned,
    panes: computed(() => scanned.value?.panes ?? []),
    loading,
    opening,
    failure,
    fail,
    scan,
    openFile,
    openLink,
  }
}
