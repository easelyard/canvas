import type { TerminalRef } from '../../../../shared/ids.ts'
import { computed, shallowReactive, shallowRef, watch } from 'vue'
import { apiContext, apiRevision, isCurrentApi, orderedWrite, segment } from '../../api/api.ts'
import { insertNoteContent } from '../../utils/notes/note-document.ts'
import { pendingWrites } from '../pending-writes.ts'
import { createKeepaliveCopies } from '../../utils/keepalive.ts'
import type { NoteInsertion, NoteOwner } from '../notes/note-uploads.ts'
import type { ComposerView } from '../../api/types.ts'
import { createAutosave } from '../../utils/autosave.ts'
import { t } from '../../plugins/i18n.ts'
import { notify } from '../notify.ts'
export { composerHasContent, sentFiles } from '../../utils/terminal/composer-content.ts'

export const composerOwner = (target: TerminalRef): NoteOwner => ({
  key: `composer:${target.terminalId}`,
  path: `/api/terminals/${segment(target.terminalId)}/composer`,
})

const remote = shallowRef<Record<string, ComposerView>>({})
// Unsaved local text wins over peer snapshots until its own write settles.
const drafts = shallowReactive(
  new Map<string, { target: TerminalRef; base: string; content: string }>(),
)
const timers = createAutosave()
const saving = new Map<string, Promise<ComposerView | undefined>>()
const copies = createKeepaliveCopies()

export function resetComposers() {
  timers.clear()
  saving.clear()
  copies.forget()
  drafts.clear()
  remote.value = {}
}
watch(apiRevision, resetComposers)
pendingWrites.onFlush((keepalive) => {
  for (const { target } of drafts.values()) saveComposer(target, keepalive)
})

export function applyComposers(value: Record<string, ComposerView>) {
  remote.value = value
}

/** A closed window's unsaved text has nowhere to go. */
export function discardComposerDraft(target: TerminalRef) {
  const current = target.terminalId
  timers.cancel(current)
  drafts.delete(current)
  pendingWrites.discard(composerOwner(target).key)
}
/** Store the draft without waiting; failures stay visible on the composer until a retry stores it. */
export function saveComposer(target: TerminalRef, keepalive = false) {
  void flushComposer(target, keepalive).catch(notify.error)
}

export function useComposer(target: () => TerminalRef) {
  return computed(() => {
    const current = target().terminalId,
      view = remote.value[current]
    return {
      content: drafts.get(current)?.content ?? view?.content ?? '',
      attachments: view?.attachments ?? [],
    }
  })
}

export function editComposer(target: TerminalRef, content: string) {
  const current = target.terminalId
  const base = drafts.get(current)?.base ?? remote.value[current]?.content ?? ''
  drafts.set(current, { target, base, content })
  pendingWrites.start(composerOwner(target).key)
  timers.schedule(current, () => saveComposer(target))
}

/** A file finishing after its editor closed still lands at its recorded position. */
export function insertComposerAttachment(target: TerminalRef, value: NoteInsertion) {
  const current = target.terminalId
  editComposer(
    target,
    insertNoteContent(drafts.get(current)?.content ?? remote.value[current]?.content ?? '', value),
  )
}

/** Save pending text and return the exact stored version it produced. */
export async function flushComposer(
  target: TerminalRef,
  keepalive = false,
): Promise<ComposerView | undefined> {
  const current = target.terminalId,
    owner = composerOwner(target),
    context = apiContext()
  const previous = saving.get(current)
  // A closing page may cancel the save in flight, so a keepalive copy of the latest text goes out,
  // unless a keepalive request already carries exactly that text.
  // That save, then the edit timer or a flush waiting on it, still stores and confirms the text.
  if (keepalive && previous) {
    const latest = drafts.get(current)
    if (latest && copies.claim(current, latest.content))
      void orderedWrite(
        owner.path,
        { base: latest.base, content: latest.content },
        true,
        context,
      ).catch(() => copies.release(current, latest.content))
    return
  }
  timers.cancel(current)
  if (previous) await previous.catch(() => undefined)
  if (!isCurrentApi(context)) return
  const draft = drafts.get(current)
  if (!draft) return remote.value[current]
  pendingWrites.start(owner.key)
  if (keepalive) copies.claim(current, draft.content)
  const request = orderedWrite<ComposerView>(
    owner.path,
    { base: draft.base, content: draft.content },
    keepalive,
    context,
  )
  saving.set(current, request)
  try {
    const view = await request
    if (!isCurrentApi(context)) return
    // An edit made meanwhile stays a draft even when it restores this text: a copy of the text
    // between them may have been stored after this save.
    if (view.content !== draft.content) notify.info(t('app.concurrentText'))
    const latest = drafts.get(current)
    if (latest === draft) {
      drafts.delete(current)
      pendingWrites.saved(owner.key)
    } else if (latest) latest.base = draft.content
    const known = remote.value[current]
    if (!view.id) {
      const { [current]: _released, ...rest } = remote.value
      remote.value = rest
    } else if (!known || known.id !== view.id || known.version < view.version)
      remote.value = { ...remote.value, [current]: view }
    return view
  } catch (error) {
    if (isCurrentApi(context) && drafts.get(current) === draft)
      pendingWrites.failed(owner.key, () => saveComposer(target))
    throw error
  } finally {
    if (saving.get(current) === request) {
      saving.delete(current)
      copies.forget(current)
    }
  }
}
