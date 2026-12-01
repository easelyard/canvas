// Automation as the browser shows it: who holds or keeps a window, the page's records, what people
// can change, and the requests that wait for a person's answer.
import { computed, shallowRef, watch } from 'vue'
import { useToast } from '@nuxt/ui/composables/useToast'
import type {
  AutomationAnswer,
  AutomationGrant,
  AutomationPrompt,
  AutomationTrust,
  AutomationView,
  AutomationWindow,
} from '../../../../shared/automation'
import { api, apiContext, isCurrentApi, segment } from '../../api/api'
import { t } from '../../plugins/i18n'
import { useViewStore } from '../../stores/view'
import { useWorkspaceStore } from '../../stores/workspace'
import { notify, toastAction } from '../notify'
import { useWindowPlace } from './window-place'

const same = (a: AutomationWindow, sourceId: string, windowId: string) =>
  a.sourceId === sourceId && a.windowId === windowId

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
      summary.value?.takeovers.find((item) => same(item, sourceId, windowId)),
    /** Whether a person keeps the window to themselves, also shown in every browser. */
    exclusive: (sourceId: string, windowId: string) =>
      !!summary.value?.exclusive.some((item) => same(item, sourceId, windowId)),
    /** The sessions a terminal started. */
    startedIn: (sourceId: string, windowId: string) =>
      summary.value?.sessions.filter(
        (item) => item.sourceId === sourceId && item.windowId === windowId,
      ) ?? [],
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
export const revokeGrant = (id: string, grant: AutomationGrant) =>
  post(`/api/automation/sessions/${segment(id)}/revoke-grant`, grant).catch(notify.error)

/** The Automation page's sessions and log, fetched again whenever automation changes. */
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

/**
 * Each request waiting for a person is a notice in every browser with Automation on, until it is
 * answered here or elsewhere, or runs out. Its three answers stay in view; 更多 swaps them for
 * the trust the whole session may be given instead.
 */
export function useAutomationPrompts() {
  const workspace = useWorkspaceStore()
  const automation = useAutomation()
  const place = useWindowPlace()
  const toast = useToast()
  const shown = new Map<string, AutomationPrompt>()
  const id = (prompt: AutomationPrompt) => `automation-prompt:${prompt.id}`

  function answer(prompt: AutomationPrompt, value: AutomationAnswer) {
    const context = apiContext()
    void post(`/api/automation/prompts/${segment(prompt.id)}`, { answer: value }).catch(
      (reason) => {
        if (isCurrentApi(context)) notify.error(reason)
      },
    )
  }
  function title(prompt: AutomationPrompt) {
    const where = place(prompt.sourceId, prompt.windowId)
    const target =
      where.kind === 'terminal'
        ? `${where.name} › ${where.window}`
        : where.kind === 'connection'
          ? where.name
          : ''
    return t(prompt.access === 'take' ? 'automation.prompt.take' : 'automation.prompt.read', {
      name: prompt.name,
      target,
    })
  }
  /** What the notice offers: the three answers, or with more, the trust the session may get. */
  function choices(prompt: AutomationPrompt, more: boolean) {
    const action = (label: string, value: AutomationAnswer) => ({
      ...toastAction,
      label,
      onClick: () => answer(prompt, value),
    })
    return {
      description: more ? t('automation.prompt.trustDescription') : undefined,
      // No answer denies it on the server; the notice counts the time it has left.
      duration: Math.min(
        prompt.expiresAt - prompt.askedAt,
        Math.max(1000, prompt.expiresAt - Date.now()),
      ),
      actions: [
        ...(more
          ? [
              ...(prompt.access === 'read'
                ? [action(t('automation.trust.read'), 'trust-read')]
                : []),
              action(t('automation.trust.readwrite'), 'trust-readwrite'),
            ]
          : [
              action(t('automation.prompt.deny'), 'deny'),
              action(t('automation.prompt.once'), 'once'),
              action(t('automation.prompt.session'), 'session'),
            ]),
        {
          ...toastAction,
          label: t(more ? 'automation.prompt.less' : 'automation.prompt.more'),
          trailingIcon: more ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down',
          closeOnClick: false,
          onClick: () => toast.update(id(prompt), choices(prompt, !more)),
        },
      ],
    }
  }
  watch(
    () =>
      automation.enabled.value
        ? (workspace.state?.automation.prompts ?? [])
        : ([] as AutomationPrompt[]),
    (prompts) => {
      const current = new Set(prompts.map((prompt) => prompt.id))
      for (const [key, prompt] of shown)
        if (!current.has(key)) {
          shown.delete(key)
          toast.remove(id(prompt))
        }
      for (const prompt of prompts)
        if (!shown.has(prompt.id)) {
          shown.set(prompt.id, prompt)
          notify.info(title(prompt), {
            id: id(prompt),
            icon: prompt.access === 'take' ? 'i-lucide-hand' : 'i-lucide-bot',
            ...choices(prompt, false),
          })
        }
    },
    { immediate: true },
  )
}
