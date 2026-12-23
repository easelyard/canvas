import { defineStore } from 'pinia'
import { createEventHook } from '@vueuse/core'
import { apiContext, isCurrentApi, orderedWrite, requireCurrentApi, segment } from '../api/api.ts'
import { createAutosave } from '../utils/autosave.ts'
import { t } from '../plugins/i18n.ts'
import { notify } from '../composables/notify.ts'
import type { NoteInsertion } from '../composables/notes/note-uploads.ts'
import { insertNoteContent, NOTE_LIMIT } from '../utils/notes/note-document.ts'
import { guardPageExit, pendingWrites } from '../composables/pending-writes.ts'
import { createKeepaliveCopies } from '../utils/keepalive.ts'
import { createLayoutSaves, type LayoutPatch } from '../utils/canvas/layout-saves.ts'
import { createPendingEdits, mergeNoteEdits, type NoteEdit } from '../utils/canvas/pending-edits.ts'
import type { Canvas, NotePatch, NoteCanvasNode } from '../api/types.ts'
import { useWorkspaceStore } from './workspace.ts'

const LAYOUT_SAVE_DELAY_MS = 450
/** The save-status owner of a canvas's card positions and sizes. */
export const layoutOwner = (canvasId: string) => `layout:${canvasId}`

/**
 * This browser's unsaved note text and card geometry. Edits apply to the shared
 * canvases at once, are written in the background, and survive a reload of the tab.
 */
export const useEditsStore = defineStore('edits', () => {
  const workspace = useWorkspaceStore()
  const pendingNotes = new Map<string, NoteEdit>()
  const savingNotes = new Map<string, NoteEdit>()
  const noteTimers = createAutosave()
  let noteSave: Promise<boolean> | undefined
  const noteCopies = createKeepaliveCopies()
  const layoutSaves = createLayoutSaves()
  const pendingLayouts = layoutSaves.pending
  const layoutTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const stored = createPendingEdits(sessionStorage)
  /** The endpoint whose stored drafts are loaded; empty until its first snapshot. */
  let draftBase = ''
  /** A staged layout draft counts as unsaved work when the page is closed. */
  let unsavedDraft = () => false
  const noteChanged = createEventHook<{ id: string; patch: NotePatch }>()

  const unsavedNotes = () => [...savingNotes.values(), ...pendingNotes.values()]
  function checkpoint() {
    stored.save(draftBase, pendingLayouts, unsavedNotes())
  }

  function discardNote(id: string) {
    noteTimers.cancel(id)
    pendingNotes.delete(id)
    savingNotes.delete(id)
    pendingWrites.discard(id)
  }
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
    const drafts = stored.read(draftBase, next, unplaced)
    for (const [canvasId, nodes] of drafts.layouts)
      for (const [id, patch] of nodes) layoutSaves.set(canvasId, id, patch)
    for (const edit of drafts.notes) pendingNotes.set(edit.id, edit)
    restored = pendingLayouts.size > 0 || pendingNotes.size > 0
  }
  function noteDrafts() {
    return new Map(mergeNoteEdits(unsavedNotes()).map((edit) => [edit.id, edit.patch]))
  }
  /** After a snapshot is applied: drop work on canvases and cards that no longer exist. */
  function settle(next: Canvas[]) {
    for (const id of new Set([...layoutTimers.keys(), ...pendingLayouts.keys()]))
      if (!next.some((canvas) => canvas.id === id)) dropLayout(id)
    for (const edit of unsavedNotes()) if (!workspace.noteById(edit.id)) discardNote(edit.id)
    checkpoint()
    if (restored) {
      restored = false
      queueMicrotask(() => saveAll())
    }
  }

  function editNote(id: string, patch: NotePatch) {
    const row = workspace.notes.get(id)
    if (!row) return
    const changed = Object.fromEntries(
      Object.entries(patch).filter(([key, value]) => row.note[key as keyof NotePatch] !== value),
    ) as NotePatch
    if (!Object.keys(changed).length) return
    const prior = pendingNotes.get(id)
    const base = prior?.base ?? (changed.content !== undefined ? row.note.content : undefined)
    pendingNotes.set(id, { id, base, patch: { ...prior?.patch, ...changed } })
    for (const reference of row.references) Object.assign(reference, changed)
    checkpoint()
    pendingWrites.start(id)
    noteTimers.schedule(id, () => void flushNotes(undefined, { force: false }))
    void noteChanged.trigger({ id, patch: changed })
  }
  // An upload may finish after the editor has switched to another note.
  function noteAttachment(id: string) {
    return (value: NoteInsertion) => {
      const note = workspace.noteById(id)
      if (!note) return
      const content = insertNoteContent(note.content, value)
      if (content.length > NOTE_LIMIT) notify.error(t('panels.note.tooLong'))
      else editNote(id, { content })
    }
  }

  const writeNote = (edit: NoteEdit, keepalive: boolean, context = apiContext()) =>
    orderedWrite<NoteCanvasNode>(
      `/api/notes/${segment(edit.id)}`,
      { ...edit.patch, base: edit.base },
      keepalive,
      context,
    )
  const carried = (edit: NoteEdit) => [edit.id, JSON.stringify(edit.patch)] as const
  /** Store pending notes; `force: false` leaves those still inside their typing pause. */
  async function flushNotes(
    canvasId?: string,
    options: { force?: boolean; keepalive?: boolean } = {},
  ): Promise<boolean> {
    const context = apiContext(),
      { force = true, keepalive = false } = options
    const applies = (id: string) =>
      !canvasId ||
      workspace.canvases
        .find((canvas) => canvas.id === canvasId)
        ?.nodes.some((node) => node.type === 'note' && node.id === id)
    // A failed earlier batch leaves its edits pending; this flush sends them again with its own.
    if (noteSave) {
      // A closing page may cancel the save in flight, so a keepalive copy of every unsaved note
      // goes out, unless a keepalive request already carries exactly its fields.
      // That save and the flush after it still store and confirm them.
      if (keepalive)
        for (const edit of mergeNoteEdits(unsavedNotes())) {
          const [key, value] = carried(edit)
          if (applies(edit.id) && noteCopies.claim(key, value))
            void writeNote(edit, true, context).catch(() => noteCopies.release(key, value))
        }
      await noteSave
      return isCurrentApi(context) && flushNotes(canvasId, options)
    }
    const batch = [...pendingNotes.entries()].filter(
      ([key]) => applies(key) && (force || !noteTimers.has(key)),
    )
    if (!batch.length) return true
    for (const [key, edit] of batch) {
      noteTimers.cancel(key)
      pendingNotes.delete(key)
      savingNotes.set(key, edit)
      pendingWrites.start(edit.id)
    }
    // Notes are independent, so a page being discarded sends all of them at once.
    noteSave = (async () => {
      const results = await Promise.all(
        batch.map(async ([key, edit]) => {
          try {
            if (keepalive) noteCopies.claim(...carried(edit))
            const saved = await writeNote(edit, keepalive, context)
            if (savingNotes.get(key) !== edit) return true
            if (edit.patch.content !== undefined && saved.content !== edit.patch.content)
              notify.info(t('app.concurrentText'))
            savingNotes.delete(key)
            if (!pendingNotes.has(key)) pendingWrites.saved(edit.id)
            return true
          } catch (reason) {
            if (!isCurrentApi(context) || savingNotes.get(key) !== edit) return true
            savingNotes.delete(key)
            if (workspace.noteById(edit.id)) {
              pendingNotes.set(key, {
                ...edit,
                base: edit.base ?? pendingNotes.get(key)?.base,
                patch: { ...edit.patch, ...pendingNotes.get(key)?.patch },
              })
              pendingWrites.failed(edit.id, () => void flushNotes())
            } else if (!pendingNotes.has(key)) pendingWrites.discard(edit.id)
            notify.error(reason)
            return false
          }
        }),
      )
      if (!isCurrentApi(context)) return false
      checkpoint()
      await workspace.sync().catch(notify.error)
      return isCurrentApi(context) && results.every(Boolean)
    })()
    let saved = false
    try {
      saved = await noteSave
    } finally {
      if (isCurrentApi(context)) {
        noteSave = undefined
        noteCopies.forget()
      }
    }
    if (!saved || !isCurrentApi(context)) return false
    return force ? flushNotes(canvasId, options) : true
  }

  /** Move or resize a card now; the write follows shortly, batched per canvas. */
  function editLayout(canvasId: string, id: string, patch: LayoutPatch) {
    const node = workspace.canvases
      .find((canvas) => canvas.id === canvasId)
      ?.nodes.find((item) => item.id === id)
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
        (batch) =>
          orderedWrite(
            `/api/canvases/${segment(canvasId)}/layout`,
            { nodes: [...batch].map(([id, patch]) => ({ id, ...patch })) },
            keepalive,
            context,
          ),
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

  /** Send every pending note and layout without waiting on one another. */
  function saveAll(keepalive = false) {
    void flushNotes(undefined, { keepalive })
    for (const id of pendingLayouts.keys()) void flushLayout(id, keepalive).catch(notify.error)
  }
  /** Store everything and report whether it all reached the server. */
  async function flushAll() {
    const context = apiContext()
    try {
      do {
        if (!(await flushNotes()) || !isCurrentApi(context)) return false
        await Promise.all([...pendingLayouts.keys()].map((id) => flushLayout(id)))
        if (!isCurrentApi(context)) return false
      } while (pendingLayouts.size || pendingNotes.size || savingNotes.size || layoutSaves.saving)
      return true
    } catch (reason) {
      if (isCurrentApi(context)) notify.error(reason)
      return false
    }
  }

  /** Leaving the instance keeps unsaved work in this tab's storage for its return. */
  function suspend() {
    checkpoint()
    draftBase = ''
    restored = false
    for (const timer of layoutTimers.values()) clearTimeout(timer)
    layoutTimers.clear()
    layoutSaves.reset()
    for (const edit of unsavedNotes()) discardNote(edit.id)
    noteTimers.clear()
    noteSave = undefined
    noteCopies.forget()
    unsavedDraft = () => false
  }

  guardPageExit(pendingWrites, () => unsavedDraft())
  pendingWrites.onFlush(saveAll)

  return {
    pendingLayouts,
    /** The canvas view reports a layout draft that closing the page would lose. */
    guardDraft(unsaved: () => boolean) {
      unsavedDraft = unsaved
      return () => {
        if (unsavedDraft === unsaved) unsavedDraft = () => false
      }
    },
    onNoteChanged: noteChanged.on,
    adopt,
    noteDrafts,
    settle,
    editNote,
    noteAttachment,
    flushNotes,
    editLayout,
    flushLayout,
    flushAll,
    discard,
    suspend,
  }
})
