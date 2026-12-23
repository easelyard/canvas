// Automation as the browser shows it: who holds or keeps a window, whether sessions are at work,
// and the sessions the Automation page reads.
import { computed, ref, watch } from 'vue'
import type { AutomationSessionView } from '../../../../shared/automation.ts'
import type { Edit } from '../../../../shared/operations.ts'
import { api, ApiError, segment } from '../../api/api.ts'
import { useViewStore } from '../../stores/view.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import type { CanvasIndicator } from '../../utils/workspace/canvas-status.ts'
import { useApiResource } from '../api-resource.ts'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import { usePagedList, usePageSize } from '../feature/paged-list.ts'
import { windowAutomation } from '../terminal/window-automation.ts'
import { placeLabel, useWindowPlace, type PlaceLinkLabel } from '../workspace/window-place.ts'

export function useAutomation() {
  const workspace = useWorkspaceStore()
  const view = useViewStore()
  const enabled = computed(() => view.features.includes('automation'))
  const summary = computed(() => workspace.state?.automation)
  const sessions = computed(() => summary.value?.sessions ?? [])
  return {
    enabled,
    summary,
    /** The sessions that run, with whether each is at work. */
    sessions,
    /**
     * Automation's row in the sidebar, as an agent's: a question waiting asks for attention; else
     * at work while any session is, idle while some run, and the dot alone when none does.
     */
    indicator: computed<CanvasIndicator | undefined>(() => {
      const count = sessions.value.length
      const prompts = summary.value?.prompts.length ?? 0
      // Nothing running and nothing waiting: the row carries neither a dot nor a count.
      if (!count && !prompts) return undefined
      return {
        count,
        status: prompts
          ? 'attention'
          : sessions.value.some((session) => session.state === 'active')
            ? 'working'
            : 'idle',
      }
    }),
    /** The session holding the window, which every browser shows whatever its Features. */
    takeover: (terminalId: string) => windowAutomation(terminalId)?.takeover ?? undefined,
    /** Whether a person keeps the window to themselves, also shown in every browser. */
    exclusive: (terminalId: string) => !!windowAutomation(terminalId)?.exclusive,
  }
}
export function useAutomationEdit(kind: Edit['kind'], id: () => string) {
  const workspace = useWorkspaceStore()
  return computed(() =>
    workspace.state?.automation.edits?.find((e) => e.kind === kind && e.id === id()),
  )
}
/** A window as automation's records name it, with the names they kept once it is gone. */
type NamedWindow = {
  connectionId?: string
  runtimeId?: string
  terminalId?: string
  connection?: string
  window?: string
}
/**
 * A window as automation's lists name it: by its names now, a link while it is open; once it is
 * gone, by the names its record kept, so a record still says where it happened.
 */
export function useAutomationPlace() {
  const scene = useCanvasScene()
  const windowPlace = useWindowPlace()
  return (window: NamedWindow): PlaceLinkLabel => {
    return placeLabel(
      scene.reveal,
      windowPlace(window),
      window.connection && window.window
        ? { connection: window.connection, window: window.window }
        : undefined,
    )
  }
}
/** The Automation page's sessions, a page at a time, read again whenever automation changes. */
export function useAutomationSessions() {
  const workspace = useWorkspaceStore()
  const page = ref(1)
  const size = usePageSize('canvas:automation:page-size')
  const list = usePagedList<AutomationSessionView>(
    '/api/automation/sessions',
    () => new URLSearchParams({ size: String(size.value), page: String(page.value) }),
    () => workspace.state?.automation.revision,
  )
  // The size is shared by this browser's tabs, so another one may change it.
  watch(size, () => {
    page.value = 1
  })
  // A list that grew shorter answers with its last page.
  watch(
    list.result,
    (answer) => {
      if (answer) page.value = answer.page
    },
    { flush: 'post' },
  )
  return { ...list, page, size }
}

/**
 * One session with its whole timeline, read again whenever automation changes; null once the page
 * no longer keeps it.
 */
export function useAutomationSession(id: string) {
  const workspace = useWorkspaceStore()
  return useApiResource(
    () => {
      const { state } = workspace
      return state && `${state.instanceId}/${state.automation.revision}`
    },
    async (signal) => {
      try {
        return await api<AutomationSessionView>(`/api/automation/sessions/${segment(id)}`, {
          signal,
        })
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 404) return null
        throw reason
      }
    },
  )
}
