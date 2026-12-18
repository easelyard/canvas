import { useRoute } from 'vue-router'
import { useLocalStorage } from '@vueuse/core'
import type { Edit } from '../../../../shared/operations.ts'
import { confirmAction } from './dialogs.ts'
// Automation as the browser shows it: who holds or keeps a window, the sessions and whether they
// are at work, the page's records, what people can change, and the requests that wait for a
// person's answer.
import { computed, ref, shallowRef, watch } from 'vue'
import { useToast } from '@nuxt/ui/composables/useToast'
import {
  type AutomationAnswer,
  type AutomationPrompt,
  type AutomationSessionView,
  type AutomationPreset,
  type AutomationWindow,
} from '../../../../shared/automation.ts'
import { api, apiContext, isCurrentApi, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { useShellStore } from '../../stores/shell.ts'
import { useViewStore } from '../../stores/view.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import type { CanvasIndicator } from '../../utils/workspace/canvas-status.ts'
import { notify, toastAction } from '../notify.ts'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import {
  placeLabel,
  placeText,
  sentenceName,
  useWindowPlace,
  type PlaceLinkLabel,
} from './window-place.ts'
import { windowAutomation } from '../terminal/window-automation.ts'
import { usePagedList } from '../paged-list.ts'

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
    takeover: (runtimeId: string, windowId: string) =>
      windowAutomation(runtimeId, windowId)?.takeover ?? undefined,
    /** Whether a person keeps the window to themselves, also shown in every browser. */
    exclusive: (runtimeId: string, windowId: string) =>
      !!windowAutomation(runtimeId, windowId)?.exclusive,
  }
}
/** A window as automation's records name it, with the names they kept once it is gone. */
type NamedWindow = {
  connectionId?: string
  runtimeId?: string
  windowId?: string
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
  const workspace = useWorkspaceStore()
  return (window: NamedWindow): PlaceLinkLabel => {
    const runtime = window.runtimeId
      ? workspace.state?.runtimes.find((item) => item.id === window.runtimeId)
      : undefined
    const connectionId = runtime?.connectionId ?? window.connectionId
    if (!connectionId) return { icon: 'i-lucide-unplug', label: t('assets.removed') }
    return placeLabel(
      scene.reveal,
      windowPlace(
        window.runtimeId
          ? { runtimeId: window.runtimeId, windowId: window.windowId, connectionId }
          : { connectionId },
      ),
      window.connection && window.window
        ? { connection: window.connection, window: window.window }
        : undefined,
    )
  }
}
/** Opens a session on the Automation page, or the page's list of them. */
export function showSession(id?: string) {
  useShellStore().featurePage = { feature: 'automation', ...(id ? { focus: id } : {}) }
}

const post = (path: string, body: object = {}) =>
  api(path, { method: 'POST', body: JSON.stringify(body) })

/** Keeps the window for people, or stops; 收回 keeps it, which ends a takeover at once. */
export const keepWindow = (window: AutomationWindow, exclusive: boolean) =>
  post('/api/automation/exclusive', {
    runtimeId: window.runtimeId,
    windowId: window.windowId,
    exclusive,
  }).catch(notify.error)
const skipUnsafe = useLocalStorage('canvas:automation:skip-unsafe', false, { writeDefaults: false })
function confirmUnsafe(submit: () => Promise<unknown>) {
  return confirmAction({
    title: t('automation.unsafe'),
    description: t('automation.risk'),
    button: t('automation.preset.unsafe'),
    danger: true,
    remember: {
      label: t('automation.noWarning'),
      save: () => {
        skipUnsafe.value = true
      },
    },
    submit,
  })
}
export function setSessionPreset(id: string, preset: AutomationPreset) {
  const context = apiContext()
  const submit = () =>
    api(
      `/api/automation/sessions/${segment(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ preset }),
      },
      context,
    )
  if (preset === 'unsafe' && !skipUnsafe.value) return confirmUnsafe(submit)
  return submit().catch(notify.error)
}
export const endSession = (id: string) =>
  post(`/api/automation/sessions/${segment(id)}/end`).catch(notify.error)
/** Forgets one session the page keeps as history, with its timeline. */
export const forgetSession = (id: string) =>
  api(`/api/automation/sessions/${segment(id)}`, { method: 'DELETE' })
/** Forgets every session the page keeps as history. */
export const forgetHistory = () => api('/api/automation/history', { method: 'DELETE' })
export function useAutomationEdit(kind: Edit['kind'], id: () => string) {
  const workspace = useWorkspaceStore()
  return computed(() =>
    workspace.state?.automation.edits?.find((e) => e.kind === kind && e.id === id()),
  )
}
export async function stopEdit({ kind, id, sessionId }: Edit, undo: boolean) {
  try {
    const result = await api<{ restored: number; skipped: number }>('/api/automation/edits', {
      method: 'POST',
      body: JSON.stringify({ kind, id, sessionId, undo }),
    })
    if (undo) notify.info(t('automation.undoResult', { ...result }))
  } catch (error) {
    notify.error(error)
  }
}
export const takeBackAll = (session: AutomationSessionView, edits: Edit[]) =>
  Promise.all([
    ...session.takeovers.map((item) => keepWindow(item, true)),
    ...edits.filter((e) => e.active).map((e) => stopEdit(e, false)),
  ])
/**
 * One session with its whole timeline, read again whenever automation changes; null once the page
 * no longer keeps it.
 */
export function useAutomationSession(id: () => string) {
  const workspace = useWorkspaceStore()
  const result = shallowRef<AutomationSessionView | null>()
  const pending = ref(false)
  const failure = shallowRef<unknown>()
  const tick = ref(0)
  let latest = 0
  watch(
    () =>
      [
        workspace.state?.instanceId,
        workspace.state?.automation.revision,
        id(),
        tick.value,
      ] as const,
    async (values, previous) => {
      if (!workspace.state) return
      const current = values[2]
      if (!current) {
        result.value = undefined
        failure.value = undefined
        pending.value = false
        return
      }
      // Another session: nothing of the last one stays on its page while this one is read.
      if (current !== previous?.[2]) result.value = undefined
      const request = ++latest,
        context = apiContext()
      pending.value = true
      try {
        const value = await api<AutomationSessionView>(
          `/api/automation/sessions/${segment(current)}`,
          undefined,
          context,
        )
        if (request !== latest || !isCurrentApi(context)) return
        result.value = value
        failure.value = undefined
      } catch (reason) {
        if (request !== latest || !isCurrentApi(context)) return
        // A session the page no longer keeps leaves for the list; another failure keeps what it had.
        if ((reason as { status?: number } | undefined)?.status === 404) {
          result.value = null
          failure.value = undefined
        } else failure.value = reason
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

/** The Automation page's sessions, a page at a time, read again whenever automation changes. */
export function useAutomationSessions(query: () => { size: number; page: number }) {
  const workspace = useWorkspaceStore()
  return usePagedList<AutomationSessionView>(
    '/api/automation/sessions',
    () => {
      const { size, page } = query()
      return new URLSearchParams({ size: String(size), page: String(page) })
    },
    () => workspace.state?.automation.revision,
  )
}

/** Answers a request; a request no longer waiting says so. */
export function answerPrompt(prompt: AutomationPrompt, value: AutomationAnswer) {
  const context = apiContext()
  const submit = () =>
    api(
      `/api/automation/prompts/${segment(prompt.id)}`,
      { method: 'POST', body: JSON.stringify({ answer: value }) },
      context,
    )
  if (value === 'preset-unsafe' && !skipUnsafe.value) return confirmUnsafe(submit)
  void submit().catch((reason) => {
    if (isCurrentApi(context)) notify.error(reason)
  })
}

/** The answers a request offers: three, or with more, the preset its whole session may get. */
export function promptAnswers(prompt: AutomationPrompt, more: boolean) {
  return more
    ? [
        ...(prompt.access === 'read'
          ? [{ label: t('automation.preset.view'), value: 'preset-view' as const }]
          : []),
        { label: t('automation.preset.unsafe'), value: 'preset-unsafe' as const },
      ]
    : [
        { label: t('automation.prompt.deny'), value: 'deny' as const },
        { label: t('automation.prompt.once'), value: 'once' as const },
        {
          label: t(
            prompt.operation ? 'automation.prompt.actionSession' : 'automation.prompt.session',
          ),
          value: 'session' as const,
        },
      ]
}

/**
 * What a request says. A session names itself, so where it started (its connection, which only
 * people name, and its terminal) is said with it: two sessions of one name are told apart.
 */
export function usePromptTitle() {
  const place = useWindowPlace()
  const route = useRoute()
  const shell = useShellStore()
  return (prompt: AutomationPrompt) => {
    const { origin, operation, resource } = prompt
    const current = !shell.featurePage && route.params.canvas === prompt.windowId
    const message =
      operation === 'canvases.take'
        ? current
          ? 'arrangeCurrent'
          : 'arrange'
        : operation
          ? !resource || resource === operation
            ? 'simple'
            : 'action'
          : prompt.access
    return t('automation.prompt.' + message, {
      name: sentenceName(prompt.name),
      origin: placeText(place(origin)),
      action: operation ? t('automation.ops.' + operation.replace('.', '_')) : '',
      target: operation ? sentenceName(resource ?? '') : placeText(place(prompt)),
    })
  }
}

/**
 * Each request waiting for a person is a notice in every browser with Automation on, until it is
 * answered here or elsewhere, or runs out; one dismissed here waits on the Automation page. Its
 * three answers stay in view; 更多 swaps them for the preset the whole session may be given.
 */
export function useAutomationPrompts() {
  const workspace = useWorkspaceStore()
  const automation = useAutomation()
  const title = usePromptTitle()
  const toast = useToast()
  /** Each prompt shown here: what it says, whether it offers more, and when it arrived. */
  interface Shown {
    prompt: AutomationPrompt
    title: string
    more: boolean
    /** On this browser's own clock; the server's deadline is counted from it. */
    at: number
  }
  const shown = new Map<string, Shown>()
  const id = (prompt: AutomationPrompt) => `automation-prompt:${prompt.id}`

  /** The notice as it is now; every change to it keeps counting the time it had left. */
  function notice(entry: Shown) {
    const { prompt, more } = entry
    return {
      title: entry.title,
      description: more ? t('automation.prompt.presetDescription') : undefined,
      // The server denies it when its time is up, which also removes the notice.
      duration: Math.max(1000, prompt.expiresAt - prompt.askedAt - (performance.now() - entry.at)),
      actions: [
        ...promptAnswers(prompt, more).map(({ label, value }) => ({
          ...toastAction,
          label,
          onClick: () => answerPrompt(prompt, value),
        })),
        ...(prompt.operation
          ? []
          : [
              {
                ...toastAction,
                label: t(more ? 'automation.prompt.less' : 'automation.prompt.more'),
                trailingIcon: more ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down',
                closeOnClick: false,
                onClick: () => {
                  entry.more = !more
                  toast.update(id(prompt), notice(entry))
                },
              },
            ]),
      ],
    }
  }
  // Each prompt with what it says now: names follow the windows as their connections list them.
  watch(
    () =>
      (automation.enabled.value ? (workspace.state?.automation.prompts ?? []) : []).map(
        (prompt) => ({ prompt, title: title(prompt) }),
      ),
    (prompts) => {
      const current = new Set(prompts.map(({ prompt }) => prompt.id))
      for (const [key, { prompt }] of shown)
        if (!current.has(key)) {
          shown.delete(key)
          toast.remove(id(prompt))
        }
      for (const { prompt, title } of prompts) {
        const entry = shown.get(prompt.id)
        if (!entry) {
          const created: Shown = { prompt, title, more: false, at: performance.now() }
          shown.set(prompt.id, created)
          const { title: heading, ...rest } = notice(created)
          notify.info(heading, {
            id: id(prompt),
            icon: prompt.access === 'take' ? 'i-lucide-hand' : 'i-lucide-bot',
            ...rest,
          })
        } else if (entry.title !== title) {
          entry.title = title
          toast.update(id(prompt), notice(entry))
        }
      }
    },
    { immediate: true },
  )
}
