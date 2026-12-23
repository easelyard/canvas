import type { TerminalRef } from '../../../../shared/ids.ts'
import { computed, shallowRef } from 'vue'
import { createEventHook } from '@vueuse/core'
import { ApiError, orderedWrite, segment } from '../../api/api.ts'
import type { ComposerView } from '../../api/types.ts'
import { insertNoteContent } from '../../utils/notes/note-document.ts'
import type { NoteInsertion, NoteOwner } from '../notes/note-uploads.ts'
import { createTextSaves, type TextEdit } from '../notes/text-saves.ts'

export const composerOwner = (target: TerminalRef): NoteOwner => ({
  key: `composer:${target.terminalId}`,
  path: `/api/terminals/${segment(target.terminalId)}/composer`,
})

/** The stored composers, by terminal; one without text or files is absent. */
const composers = shallowRef<Record<string, ComposerView>>({})
const draftsChanged = createEventHook<void>()
/** The unsaved drafts changed. */
export const onComposerDrafts = draftsChanged.on
const drafts = createTextSaves<ComposerView>({
  write: async (terminalId, { patch, base }, keepalive) => {
    const { path } = composerOwner({ terminalId })
    try {
      return await orderedWrite(path, { content: patch.content, base }, keepalive)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) discardComposerDraft({ terminalId })
      throw error
    }
  },
  stored(terminalId, view) {
    const { [terminalId]: known, ...others } = composers.value
    if (!view.id) composers.value = others
    else if (known?.id !== view.id || known.version < view.version)
      composers.value = { ...others, [terminalId]: view }
    void draftsChanged.trigger()
  },
  owner: (terminalId) => composerOwner({ terminalId }).key,
})

/** The unsaved drafts, by terminal. */
export const composerDrafts = drafts.edits
/** Take up drafts that an earlier visit to the instance left unsaved. */
export function restoreComposerDrafts(edits: Iterable<[string, TextEdit]>) {
  for (const [terminalId, edit] of edits) drafts.edit(terminalId, edit)
}
/** Forget the instance's composers. */
export function resetComposers() {
  drafts.reset()
  composers.value = {}
}
export function applyComposers(value: Record<string, ComposerView>) {
  composers.value = value
}

/** What the composer shows: unsaved text over the stored one, until its own save settles. */
const contentOf = (terminalId: string) =>
  drafts.unsaved(terminalId)?.patch.content ?? composers.value[terminalId]?.content ?? ''
export function useComposer(target: () => TerminalRef) {
  return computed(() => {
    const { terminalId } = target()
    return {
      content: contentOf(terminalId),
      attachments: composers.value[terminalId]?.attachments ?? [],
    }
  })
}

/** Change a composer's text; `base` is the stored text it was made from. */
export function editComposer({ terminalId }: TerminalRef, content: string, base: string) {
  drafts.edit(terminalId, { patch: { content }, base })
  void draftsChanged.trigger()
}
/** A file finishing after its editor closed still lands at its recorded position. */
export function insertComposerAttachment(target: TerminalRef, value: NoteInsertion) {
  const content = contentOf(target.terminalId)
  editComposer(target, insertNoteContent(content, value), content)
}

/** Store the draft without waiting; failures stay visible on the composer until a retry stores it. */
export function saveComposer({ terminalId }: TerminalRef) {
  void drafts.save(terminalId)
}
/** Store the draft and return the composer as the server has it. */
export async function flushComposer({ terminalId }: TerminalRef) {
  await drafts.flush(terminalId)
  return composers.value[terminalId]
}
/** Store every draft and report whether they reached the server. */
export async function flushComposers() {
  const saved = await Promise.all(drafts.ids().map((terminalId) => drafts.save(terminalId)))
  return saved.every(Boolean)
}
/** A closed window's unsaved text has nowhere to go. */
export function discardComposerDraft({ terminalId }: TerminalRef) {
  drafts.discard(terminalId)
  void draftsChanged.trigger()
}
