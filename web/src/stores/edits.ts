import { defineStore } from 'pinia'
import { createEventHook } from '@vueuse/core'
import {
  apiContext,
  isCurrentApi,
  orderedWrite,
  requireCurrentApi,
  segment,
  type ApiContext,
} from '../api/api.ts'
import { t } from '../plugins/i18n.ts'
import { notify } from '../composables/notify.ts'
import type { NoteInsertion } from '../composables/notes/note-uploads.ts'
import { createTextSaves } from '../composables/notes/text-saves.ts'
import {
  composerDrafts,
  onComposerDrafts,
  resetComposers,
  restoreComposerDrafts,
} from '../composables/terminal/composers.ts'
import { insertNoteContent, NOTE_LIMIT } from '../utils/notes/note-document.ts'
import { guardPageExit, pendingWrites } from '../composables/pending-writes.ts'
import { createLayoutSaves, type LayoutPatch } from '../utils/canvas/layout-saves.ts'
import { createPendingEdits } from '../utils/canvas/pending-edits.ts'
import type { Canvas, NotePatch, NoteCanvasNode } from '../api/types.ts'
import { useWorkspaceStore } from './workspace.ts'

const LAYOUT_SAVE_DELAY_MS = 450
/** The save-status owner of a canvas's card positions and sizes. */
export const layoutOwner = (canvasId: string) => `layout:${canvasId}`

type StoredDrafts = ReturnType<ReturnType<typeof createPendingEdits>['read']>

function applyDrafts(
  drafts: StoredDrafts,
  layoutSaves: ReturnType<typeof createLayoutSaves>,
  noteSaves: ReturnType<typeof createTextSaves<NoteCanvasNode>>,
) {
  for (const [canvasId, nodes] of drafts.layouts)
    for (const [id, patch] of nodes) layoutSaves.set(canvasId, id, patch)
  for (const [id, edit] of drafts.notes) noteSaves.edit(id, edit)
  restoreComposerDrafts(drafts.composers)
}

function suspendEdits(
  checkpoint: () => void,
  layoutTimers: Map<string, ReturnType<typeof setTimeout>>,
  layoutSaves: ReturnType<typeof createLayoutSaves>,
  noteSaves: ReturnType<typeof createTextSaves<NoteCanvasNode>>,
) {
  checkpoint()
  for (const timer of layoutTimers.values()) clearTimeout(timer)
  layoutTimers.clear()
  layoutSaves.reset()
  noteSaves.reset()
  resetComposers()
}

function canvasNode(canvases: Canvas[], canvasId: string, id: string) {
  return canvases.find((canvas) => canvas.id === canvasId)?.nodes.find((item) => item.id === id)
}

function changedFields(note: NoteCanvasNode, patch: NotePatch) {
  return Object.fromEntries(
    Object.entries(patch).filter(([key, value]) => note[key as keyof NotePatch] !== value),
  ) as NotePatch
}

function layoutRequest(canvasId: string, keepalive: boolean, context: ApiContext) {
  return async (batch: ReadonlyMap<string, LayoutPatch>) => {
    await orderedWrite(
      `/api/canvases/${segment(canvasId)}/layout`,
      { nodes: [...batch].map(([id, patch]) => ({ id, ...patch })) },
      keepalive,
      context,
    )
  }
}

function noteAttachmentWriter(
  workspace: ReturnType<typeof useWorkspaceStore>,
  editNoteText: (id: string, content: string, base: string) => void,
) {
  return (id: string) => (value: NoteInsertion) => {
    const note = workspace.noteById(id)
    if (!note) return
    const content = insertNoteContent(note.content, value)
    if (content.length > NOTE_LIMIT) notify.error(t('panels.note.tooLong'))
    else editNoteText(id, content, note.content)
  }
}

async function flushPending(
  context: ApiContext,
  flushNotes: () => Promise<boolean>,
  flushLayouts: () => Promise<unknown>,
  hasPending: () => boolean,
) {
  do {
    if (!(await flushNotes()) || !isCurrentApi(context)) return false
    await flushLayouts()
    if (!isCurrentApi(context)) return false
  } while (hasPending())
  return true
}

/**
 * This browser's unsaved note text and card geometry. Edits apply to the shared canvases at once and
 * are written in the background. With the unsaved drafts of composers, they survive a reload of the
 * tab and the end of the session.
 */
export const useEditsStore = defineStore('edits', () => {
  const workspace = useWorkspaceStore()
  const noteSaves = createTextSaves<NoteCanvasNode>({
    write: (id, { patch, base }, keepalive) =>
      orderedWrite(`/api/notes/${segment(id)}`, { ...patch, base }, keepalive),
    stored() {
      checkpoint()
      void workspace.sync().catch(notify.error)
    },
    owner: (id) => id,
  })
  const layoutSaves = createLayoutSaves()
  const pendingLayouts = layoutSaves.pending
  const layoutTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const stored = createPendingEdits(sessionStorage)
  /** The endpoint whose stored drafts are loaded; empty until its first snapshot. */
  let draftBase = ''
  const noteChanged = createEventHook<{ id: string; patch: NotePatch }>()

  function checkpoint() {
    stored.save(draftBase, pendingLayouts, noteSaves.edits(), composerDrafts())
  }
  onComposerDrafts(checkpoint)

  function dropLayout(canvasId: string) {
    clearTimeout(layoutTimers.get(canvasId))
    layoutTimers.delete(canvasId)
    pendingLayouts.delete(canvasId)
    pendingWrites.discard(layoutOwner(canvasId))
  }
  /** Forget a deleted canvas's or removed card's unsaved work. */
  function discard(canvasId: string, nodeId?: string) {
    if (nodeId) pendingLayouts.get(canvasId)?.delete(nodeId)
    else dropLayout(canvasId)
  }

  /** A note's identity and pending content outlive any individual canvas reference. */
  let restored = false
  function adopt(next: Canvas[], unplaced: NoteCanvasNode[]) {
    if (draftBase) return
    draftBase = apiContext().base
    applyDrafts(stored.read(draftBase, next, unplaced), layoutSaves, noteSaves)
    restored = pendingLayouts.size > 0
  }
  /** After a snapshot is applied: drop work on canvases and cards that no longer exist. */
  function settle(next: Canvas[]) {
    for (const id of new Set([...layoutTimers.keys(), ...pendingLayouts.keys()]))
      if (!next.some((canvas) => canvas.id === id)) dropLayout(id)
    for (const id of noteSaves.ids()) if (!workspace.noteById(id)) noteSaves.discard(id)
    checkpoint()
    if (restored) {
      restored = false
      queueMicrotask(() => saveLayouts())
    }
  }

  /** Apply an edit to every card of the note now; its save follows. */
  function edit(id: string, patch: NotePatch, base?: string) {
    const row = workspace.notes.get(id)
    if (!row) return
    const changed = changedFields(row.note, patch)
    if (!Object.keys(changed).length) return
    for (const reference of row.references) Object.assign(reference, changed)
    noteSaves.edit(id, { patch: changed, base })
    checkpoint()
    void noteChanged.trigger({ id, patch: changed })
  }
  const editNote = (id: string, patch: Omit<NotePatch, 'content'>) => edit(id, patch)
  /** Change a note's text; `base` is the stored text it was made from. */
  const editNoteText = (id: string, content: string, base: string) => edit(id, { content }, base)
  // An upload may finish after the editor has switched to another note.
  const noteAttachment = noteAttachmentWriter(workspace, editNoteText)
  /** Store the unsaved notes, of one canvas or all, and report whether they reached the server. */
  async function flushNotes(canvasId?: string) {
    const context = apiContext()
    const canvas = workspace.canvases.find((canvas) => canvas.id === canvasId)
    const ids = noteSaves
      .ids()
      .filter((id) => !canvasId || canvas?.nodes.some((node) => node.id === id))
    const saved = await Promise.all(ids.map((id) => noteSaves.save(id)))
    return isCurrentApi(context) && saved.every(Boolean)
  }

  /** Move or resize a card now; the write follows shortly, batched per canvas. */
  function editLayout(canvasId: string, id: string, patch: LayoutPatch) {
    const node = canvasNode(workspace.canvases, canvasId, id)
    if (!node) return
    layoutSaves.set(canvasId, id, patch)
    checkpoint()
    Object.assign(node, patch)
    clearTimeout(layoutTimers.get(canvasId))
    pendingWrites.start(layoutOwner(canvasId))
    layoutTimers.set(
      canvasId,
      setTimeout(() => void flushLayout(canvasId).catch(notify.error), LAYOUT_SAVE_DELAY_MS),
    )
  }
  async function flushLayout(canvasId: string, keepalive = false) {
    const context = apiContext(),
      owner = layoutOwner(canvasId),
      tracked = pendingLayouts.has(canvasId)
    clearTimeout(layoutTimers.get(canvasId))
    layoutTimers.delete(canvasId)
    if (tracked) pendingWrites.start(owner)
    try {
      await layoutSaves.flush(
        canvasId,
        layoutRequest(canvasId, keepalive, context),
        checkpoint,
        keepalive,
      )
    } catch (reason) {
      if (isCurrentApi(context)) {
        checkpoint()
        pendingWrites.failed(owner, () => void flushLayout(canvasId).catch(notify.error))
      }
      throw reason
    }
    requireCurrentApi(context)
    if (tracked && !pendingLayouts.has(canvasId)) pendingWrites.saved(owner)
    await workspace.sync()
  }

  /** Send every pending layout without waiting on one another. */
  function saveLayouts(keepalive = false) {
    for (const id of pendingLayouts.keys()) void flushLayout(id, keepalive).catch(notify.error)
  }
  /** Store everything and report whether it all reached the server. */
  async function flushAll() {
    const context = apiContext()
    try {
      return await flushPending(
        context,
        () => flushNotes(),
        () => Promise.all([...pendingLayouts.keys()].map((id) => flushLayout(id))),
        () => !!(pendingLayouts.size || noteSaves.ids().length || layoutSaves.saving),
      )
    } catch (reason) {
      if (isCurrentApi(context)) notify.error(reason)
      return false
    }
  }

  /** Leaving the instance keeps unsaved work in this tab's storage for its return. */
  function suspend() {
    draftBase = ''
    restored = false
    suspendEdits(checkpoint, layoutTimers, layoutSaves, noteSaves)
  }

  guardPageExit(pendingWrites)
  pendingWrites.onFlush(saveLayouts)

  return {
    pendingLayouts,
    onNoteChanged: noteChanged.on,
    adopt,
    noteEdits: noteSaves.edits,
    settle,
    editNote,
    editNoteText,
    noteAttachment,
    flushNotes,
    editLayout,
    flushLayout,
    flushAll,
    discard,
    suspend,
  }
})
