// The requests that wait for a person: what they say, the answers they offer, and their notices.
import { watch } from 'vue'
import { useRoute } from 'vue-router'
import { useToast } from '@nuxt/ui/composables/useToast'
import type { AutomationPrompt } from '../../../../shared/automation.ts'
import { t } from '../../plugins/i18n.ts'
import { useShellStore } from '../../stores/shell.ts'
import { notify, toastAction } from '../notify.ts'
import { placeText, sentenceName, useWindowPlace } from '../workspace/window-place.ts'
import { answerPrompt } from './actions.ts'
import { useAutomation } from './automation.ts'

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
            prompt.operation === 'composer'
              ? 'automation.prompt.composerSession'
              : prompt.operation
                ? 'automation.prompt.actionSession'
                : 'automation.prompt.session',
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
    const { origin, operation, label } = prompt
    const current = !shell.featurePage && route.params.canvas === prompt.scope
    const message =
      operation === 'canvases.take'
        ? current
          ? 'arrangeCurrent'
          : 'arrange'
        : operation
          ? !label || label === operation
            ? 'simple'
            : 'action'
          : prompt.access
    return t('automation.prompt.' + message, {
      name: sentenceName(prompt.name),
      origin: placeText(place(origin)),
      action: operation
        ? t('automation.ops.' + (prompt.action ?? operation).replace('.', '_'))
        : '',
      target: operation ? sentenceName(label ?? '') : placeText(place(prompt)),
    })
  }
}

/**
 * Each request waiting for a person is a notice in every browser with Automation on, until it is
 * answered here or elsewhere, or runs out; one dismissed here waits on the Automation page. Its
 * three answers stay in view; “More” swaps them for the preset the whole session may be given.
 */
export function useAutomationPrompts() {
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
      ((automation.enabled.value && automation.summary.value?.prompts) || []).map((prompt) => ({
        prompt,
        title: title(prompt),
      })),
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
