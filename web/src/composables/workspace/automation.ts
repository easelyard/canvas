// Automation as the browser shows it: who holds or keeps a window, the page's records, what people
// can change, and the requests that wait for a person's answer.
import { computed, shallowRef, watch } from 'vue'
import { useToast } from '@nuxt/ui/composables/useToast'
import {
  readableName,
  type AutomationAnswer,
  type AutomationGrant,
  type AutomationPrompt,
  type AutomationSessionView,
  type AutomationTrust,
  type AutomationView,
  type AutomationWindow,
} from '../../../../shared/automation'
import { api, apiContext, isCurrentApi, segment } from '../../api/api'
import { t } from '../../plugins/i18n'
import { useViewStore } from '../../stores/view'
import { useWorkspaceStore } from '../../stores/workspace'
import { notify, toastAction } from '../notify'
import { useWindowPlace } from './window-place'
import { windowAutomation } from '../terminal/window-automation'
import { usePagedList } from '../paged-list'

export function useAutomation() {
  const workspace = useWorkspaceStore()
  const view = useViewStore()
  const enabled = computed(() => view.features.includes('automation'))
  const summary = computed(() => workspace.state?.automation)
  return {
    enabled,
    summary,
    /** The session holding the window, which every browser shows whatever its Features. */
    takeover: (sourceId: string, windowId: string) =>
      windowAutomation(sourceId, windowId)?.takeover ?? undefined,
    /** Whether a person keeps the window to themselves, also shown in every browser. */
    exclusive: (sourceId: string, windowId: string) =>
      !!windowAutomation(sourceId, windowId)?.exclusive,
    /** The sessions started in a terminal's panes. */
    startedIn: (sourceId: string, windowId: string) =>
      windowAutomation(sourceId, windowId)?.sessions ?? [],
  }
}

const post = (path: string, body: object = {}) =>
  api(path, { method: 'POST', body: JSON.stringify(body) })

/** Keeps the window for people, or stops; 收回 keeps it, which ends a takeover at once. */
export const keepWindow = (window: AutomationWindow, exclusive: boolean) =>
  post('/api/automation/exclusive', {
    sourceId: window.sourceId,
    windowId: window.windowId,
    exclusive,
  }).catch(notify.error)
export const setSessionTrust = (id: string, trust: AutomationTrust) =>
  api(`/api/automation/sessions/${segment(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ trust }),
  }).catch(notify.error)
export const endSession = (id: string) =>
  post(`/api/automation/sessions/${segment(id)}/end`).catch(notify.error)
/** Takes back what a person allowed a session on one terminal; the page's grants carry names too. */
export const revokeGrant = (id: string, { sourceId, windowId, access }: AutomationGrant) =>
  post(`/api/automation/sessions/${segment(id)}/revoke-grant`, {
    sourceId,
    windowId,
    access,
  }).catch(notify.error)

/** The Automation page's log, fetched again whenever automation changes. */
export function useAutomationView() {
  const workspace = useWorkspaceStore()
  const result = shallowRef<AutomationView>()
  let latest = 0
  watch(
    () => [workspace.state?.instanceId, workspace.state?.automation.revision],
    async () => {
      if (!workspace.state) return
      const request = ++latest,
        context = apiContext()
      // A view that cannot be read keeps the last one shown; the next change asks again.
      const value = await api<AutomationView>('/api/automation', undefined, context).catch(
        () => undefined,
      )
      if (value && request === latest && isCurrentApi(context)) result.value = value
    },
    { immediate: true },
  )
  return result
}

/** The Automation page's sessions, a page at a time, read again whenever automation changes. */
export function useAutomationSessions(query: () => { size: number; page: number; focus?: string }) {
  const workspace = useWorkspaceStore()
  return usePagedList<AutomationSessionView>(
    '/api/automation/sessions',
    () => {
      const { size, page, focus } = query()
      return new URLSearchParams({
        size: String(size),
        page: String(page),
        ...(focus ? { focus } : {}),
      })
    },
    () => workspace.state?.automation.revision,
  )
}

/** Answers a request; a request no longer waiting says so. */
export function answerPrompt(prompt: AutomationPrompt, value: AutomationAnswer) {
  const context = apiContext()
  void post(`/api/automation/prompts/${segment(prompt.id)}`, { answer: value }).catch((reason) => {
    if (isCurrentApi(context)) notify.error(reason)
  })
}

/** The answers a request offers: three, or with more, the trust its whole session may get. */
export function promptAnswers(prompt: AutomationPrompt, more: boolean) {
  return more
    ? [
        ...(prompt.access === 'read'
          ? [{ label: t('automation.trust.read'), value: 'trust-read' as const }]
          : []),
        { label: t('automation.trust.readwrite'), value: 'trust-readwrite' as const },
      ]
    : [
        { label: t('automation.prompt.deny'), value: 'deny' as const },
        { label: t('automation.prompt.once'), value: 'once' as const },
        { label: t('automation.prompt.session'), value: 'session' as const },
      ]
}

/**
 * What a request says. A session names itself, so where it started (its connection, which only
 * people name, and its terminal) is said with it: two sessions of one name are told apart.
 */
export function usePromptTitle() {
  const place = useWindowPlace()
  // Window names come from programs: each is made readable as session names are, then isolated
  // from the text around it, so no name can reorder the rest of the request.
  const isolated = (text: string) => `\u2068${readableName(text)}\u2069`
  const named = (sourceId: string, windowId?: string) => {
    const where = place(sourceId, windowId)
    return where.kind === 'terminal'
      ? `${readableName(where.name)} › ${readableName(where.window)}`
      : where.kind === 'connection'
        ? readableName(where.name)
        : t('assets.removed')
  }
  return (prompt: AutomationPrompt) =>
    t(prompt.access === 'take' ? 'automation.prompt.take' : 'automation.prompt.read', {
      name: isolated(prompt.name),
      origin: isolated(named(prompt.origin.sourceId, prompt.origin.windowId)),
      target: isolated(named(prompt.sourceId, prompt.windowId)),
    })
}

/**
 * Each request waiting for a person is a notice in every browser with Automation on, until it is
 * answered here or elsewhere, or runs out; one dismissed here waits on the Automation page. Its
 * three answers stay in view; 更多 swaps them for the trust the whole session may be given.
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
      description: more ? t('automation.prompt.trustDescription') : undefined,
      // The server denies it when its time is up, which also removes the notice.
      duration: Math.max(1000, prompt.expiresAt - prompt.askedAt - (performance.now() - entry.at)),
      actions: [
        ...promptAnswers(prompt, more).map(({ label, value }) => ({
          ...toastAction,
          label,
          onClick: () => answerPrompt(prompt, value),
        })),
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
