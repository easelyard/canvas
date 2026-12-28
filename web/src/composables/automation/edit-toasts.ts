// An agent's finished edit stays undoable as a toast with a countdown, one per canvas or note in
// every browser, until it is undone, kept, or its server deadline passes.
import { onScopeDispose, watch } from 'vue'
import { useToast, type Toast } from '@nuxt/ui/composables/useToast'
import type { Edit } from '../../../../shared/operations.ts'
import { t } from '../../plugins/i18n.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { toastAction } from '../notify.ts'
import { guardToasts } from '../toast-guard.ts'
import { stopEdit } from './actions.ts'

interface Shown {
  id: string
  key: string
  edit: Edit
  title: string
  duration: number
  deadline: number
  timer?: ReturnType<typeof setTimeout>
  busy?: boolean
}

const keyOf = (edit: Edit) => `${edit.kind}/${edit.id}`
let sequence = 0

export function useAutomationEditToasts() {
  const workspace = useWorkspaceStore()
  const toast = useToast()
  const shown = new Map<string, Shown>()
  /** Kept tombstones: a dismissed edit stays hidden until the server confirms or it changes. */
  const dismissed = new Map<string, number>()

  function objectName(edit: Edit) {
    if (edit.kind === 'canvas') return workspace.canvasName(edit.id)
    return workspace.noteById(edit.id)?.title || t('panels.note.name')
  }
  const titleOf = (edit: Edit) =>
    t('automation.edited', { name: edit.name, object: objectName(edit) })

  function options(entry: Shown): Partial<Toast> {
    return {
      title: entry.title,
      color: 'neutral',
      duration: entry.duration,
      type: 'background',
      class: 'automation-edit-toast',
      actions: [
        {
          ...toastAction,
          label: t('common.undo'),
          loading: entry.busy,
          disabled: entry.busy,
          closeOnClick: false,
          onClick: () => void undo(entry),
        },
      ],
      'onUpdate:open': (open: boolean) => {
        if (!open) void close(entry)
      },
    }
  }

  function forget(entry: Shown) {
    if (shown.get(entry.key) !== entry) return
    clearTimeout(entry.timer)
    shown.delete(entry.key)
    toast.remove(entry.id)
  }

  function expire(entry: Shown) {
    if (shown.get(entry.key) !== entry) return
    clearTimeout(entry.timer)
    shown.delete(entry.key)
    toast.remove(entry.id)
  }

  async function close(entry: Shown) {
    if (shown.get(entry.key) !== entry) return
    dismissed.set(entry.key, entry.edit.changedAt!)
    forget(entry)
    await stopEdit(entry.edit, false)
  }

  async function undo(entry: Shown) {
    if (entry.busy || shown.get(entry.key) !== entry) return
    if (performance.now() >= entry.deadline) {
      expire(entry)
      return
    }
    const changedAt = entry.edit.changedAt
    const sessionId = entry.edit.sessionId
    entry.busy = true
    toast.update(entry.id, options(entry))
    const done = await stopEdit(entry.edit, true)
    if (
      shown.get(entry.key) !== entry ||
      entry.edit.changedAt !== changedAt ||
      entry.edit.sessionId !== sessionId
    )
      return
    if (done) {
      forget(entry)
      return
    }
    entry.busy = false
    if (performance.now() < entry.deadline) toast.update(entry.id, options(entry))
    else expire(entry)
  }

  guardToasts('automation-edit', (item) =>
    [...shown.values()].some((entry) => entry.id === item.id),
  )

  watch(
    () =>
      (workspace.state?.automation.edits ?? [])
        .filter((edit) => !edit.active && edit.undo && (edit.remainingMs ?? 0) > 0)
        .map((edit) => ({ edit, title: titleOf(edit) })),
    (items) => {
      const current = new Map(items.map((item) => [keyOf(item.edit), item]))
      for (const [key, changedAt] of [...dismissed]) {
        const item = current.get(key)
        if (!item || item.edit.changedAt !== changedAt) dismissed.delete(key)
      }
      for (const [key, entry] of [...shown])
        if (!current.has(key) || dismissed.get(key) === entry.edit.changedAt) forget(entry)
      for (const [key, { edit, title }] of current) {
        if (dismissed.get(key) === edit.changedAt) continue
        const remaining = edit.remainingMs!
        const entry = shown.get(key)
        if (!entry) {
          const created: Shown = {
            id: `automation-edit:${++sequence}`,
            key,
            edit,
            title,
            duration: remaining,
            deadline: performance.now() + remaining,
          }
          shown.set(key, created)
          created.timer = setTimeout(() => expire(created), remaining)
          toast.add({ ...options(created), id: created.id })
          continue
        }
        const restarted =
          entry.edit.sessionId !== edit.sessionId || entry.edit.changedAt !== edit.changedAt
        if (!restarted && entry.title === title) continue
        entry.edit = edit
        entry.title = title
        if (restarted) {
          clearTimeout(entry.timer)
          entry.busy = false
          entry.duration = remaining
          entry.deadline = performance.now() + remaining
          entry.timer = setTimeout(() => expire(entry), remaining)
        }
        toast.update(entry.id, options(entry))
      }
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    for (const entry of [...shown.values()]) forget(entry)
    dismissed.clear()
  })
}
