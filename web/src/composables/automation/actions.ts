// What a person does to automation: keep a window, change or end a session, take back what it holds,
// answer what it asks, and delete what it left.
import { useLocalStorage } from '@vueuse/core'
import type {
  AutomationAnswer,
  AutomationPreset,
  AutomationPrompt,
  AutomationSessionView,
} from '../../../../shared/automation.ts'
import type { TerminalRef } from '../../../../shared/ids.ts'
import type { Edit } from '../../../../shared/operations.ts'
import { api, ApiError, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { confirmAction } from '../dialogs.ts'
import { notify } from '../notify.ts'

const post = <T>(path: string, body: object = {}) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(body) })
const sessionPath = (id: string) => `/api/automation/sessions/${segment(id)}`

/** Keeps the window for people, or stops; keeping it ends a takeover at once. */
export const keepWindow = ({ terminalId }: TerminalRef, exclusive: boolean) =>
  post('/api/automation/exclusive', { terminalId, exclusive }).catch(notify.error)

const skipUnsafe = useLocalStorage('canvas:automation:skip-unsafe', false, { writeDefaults: false })
/** Sends a choice of preset. Unsafe allows everything, so a person confirms it first. */
function submitPreset(unsafe: boolean, submit: () => Promise<unknown>) {
  if (!unsafe || skipUnsafe.value) return submit().catch(notify.error)
  return confirmAction({
    title: t('automation.unsafe'),
    description: t('automation.risk'),
    button: t('common.confirm'),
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
export const setSessionPreset = (id: string, preset: AutomationPreset) =>
  submitPreset(preset === 'unsafe', () =>
    api(sessionPath(id), { method: 'PATCH', body: JSON.stringify({ preset }) }),
  )
/** Answers a request; a request no longer waiting says so. */
export const answerPrompt = ({ id }: AutomationPrompt, answer: AutomationAnswer) =>
  submitPreset(answer === 'preset-unsafe', () =>
    post(`/api/automation/prompts/${segment(id)}`, { answer }),
  )

export const endSession = (id: string) => post(`${sessionPath(id)}/end`).catch(notify.error)

/** Stops an edit, or undoes it. False only when the request failed: an expired edit is already gone. */
export async function stopEdit({ kind, id, sessionId }: Edit, undo: boolean) {
  try {
    const result = await post<{ restored: number; skipped: number }>('/api/automation/edits', {
      kind,
      id,
      sessionId,
      undo,
    })
    if (undo) notify.info(t('automation.undoResult', { ...result }))
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return true
    notify.error(error)
    return false
  }
}
export const takeBackAll = (session: AutomationSessionView, edits: Edit[]) =>
  Promise.all([
    ...session.takeovers.map((item) => keepWindow(item, true)),
    ...edits.filter((edit) => edit.active).map((edit) => stopEdit(edit, false)),
  ])

/** Deletes an ended session and its timeline once a person confirms; it cannot be undone. */
export const deleteSession = ({ id, name }: AutomationSessionView) =>
  confirmAction({
    title: t('automation.forgetTitle'),
    description: t('automation.forgetDescription', { name }),
    button: t('automation.forget'),
    danger: true,
    submit: () => api(sessionPath(id), { method: 'DELETE' }),
  })
/** Deletes every ended session, saying how many. */
export const deleteHistory = (count: number) =>
  confirmAction({
    title: t('automation.forgetAllTitle'),
    description: t('automation.forgetAllDescription', { count }),
    button: t('automation.forgetAll'),
    danger: true,
    submit: () => api('/api/automation/history', { method: 'DELETE' }),
  })
