import { shallowReactive } from 'vue'
import type { NotePatch } from '../../api/types.ts'
import { t } from '../../plugins/i18n.ts'
import { createAutosave } from '../../utils/autosave.ts'
import { createKeepaliveCopies } from '../../utils/keepalive.ts'
import { notify } from '../notify.ts'
import { pendingWrites } from '../pending-writes.ts'

/** Unsaved fields of a note or of a terminal's composer. */
export interface TextEdit {
  patch: NotePatch
  /** The stored text that `patch.content` was made from; the server keeps what a peer added since. */
  base?: string
}

/** Two edits as one: the later fields over the earlier ones, made from the earlier stored text. */
const join = (earlier: TextEdit | undefined, later: TextEdit | undefined): TextEdit => ({
  patch: { ...earlier?.patch, ...later?.patch },
  base: earlier?.base ?? later?.base,
})

/**
 * The way of typed text to the server. An edit waits for a pause in the typing; a text has one
 * save under way at a time, and later edits wait for it. An edit whose save fails joins them.
 */
export function createTextSaves<Stored extends { content: string }>(options: {
  write: (id: string, edit: TextEdit, keepalive: boolean) => Promise<Stored>
  /** Takes the server's answer, in the same turn in which the edit stops being unsaved. */
  stored: (id: string, answer: Stored) => void
  /** The save-status owner of a text. */
  owner: (id: string) => string
}) {
  const { write, stored, owner } = options
  const waiting = shallowReactive(new Map<string, TextEdit>())
  const saving = shallowReactive(new Map<string, { edit: TextEdit; settled: Promise<void> }>())
  const timers = createAutosave()
  const copies = createKeepaliveCopies()

  /** What of a text the server has not confirmed. */
  const unsaved = (id: string) =>
    saving.has(id) || waiting.has(id) ? join(saving.get(id)?.edit, waiting.get(id)) : undefined
  const ids = () => [...new Set([...saving.keys(), ...waiting.keys()])]
  /** What of every text the server has not confirmed. */
  const edits = () => new Map(ids().map((id) => [id, unsaved(id)!]))

  function edit(id: string, change: TextEdit) {
    waiting.set(id, join(waiting.get(id), change))
    pendingWrites.start(owner(id))
    timers.schedule(id, () => void save(id))
  }

  async function send(id: string, edit: TextEdit, keepalive: boolean) {
    /** Whether this save still counts: a discard or a reset ends it. */
    const end = () => {
      if (saving.get(id)?.edit !== edit) return false
      copies.forget(id)
      return saving.delete(id)
    }
    try {
      const answer = await write(id, edit, keepalive)
      if (!end()) return
      stored(id, answer)
      if (edit.patch.content !== undefined && answer.content !== edit.patch.content)
        notify.info(t('app.concurrentText'))
      if (!waiting.has(id)) pendingWrites.saved(owner(id))
    } catch (error) {
      if (!end()) return
      waiting.set(id, join(edit, waiting.get(id)))
      pendingWrites.failed(owner(id), () => void save(id))
      throw error
    }
  }
  /** Store a text's edits, after a save already under way. Fails when one stays unsaved. */
  async function flush(id: string, keepalive = false) {
    while (saving.has(id)) await saving.get(id)!.settled.catch(() => {})
    const edit = waiting.get(id)
    if (!edit) return
    timers.cancel(id)
    waiting.delete(id)
    pendingWrites.start(owner(id))
    if (keepalive) copies.claim(id, JSON.stringify(edit.patch))
    const settled = send(id, edit, keepalive)
    saving.set(id, { edit, settled })
    await settled
  }
  /** As `flush`, but shows a failure; whether everything is stored. */
  async function save(id: string, keepalive = false) {
    try {
      await flush(id, keepalive)
      return true
    } catch (error) {
      notify.error(error)
      return false
    }
  }
  // A closing page may cancel the save in flight, so a keepalive copy of everything unsaved goes
  // out, unless a keepalive request already carries exactly that. The save in flight and the one
  // after it still store and confirm the text; the later one names the copy's base, by which the
  // server knows the copy for its own page's text.
  function copy(id: string) {
    const edit = unsaved(id)!,
      carried = JSON.stringify(edit.patch),
      later = waiting.get(id)
    if (later) waiting.set(id, { ...later, base: edit.base })
    if (copies.claim(id, carried)) write(id, edit, true).catch(() => copies.release(id, carried))
  }
  pendingWrites.onFlush((keepalive) => {
    for (const id of ids())
      if (keepalive && saving.has(id)) copy(id)
      else void save(id, keepalive)
  })

  function discard(id: string) {
    timers.cancel(id)
    waiting.delete(id)
    saving.delete(id)
    copies.forget(id)
    pendingWrites.discard(owner(id))
  }
  return {
    ids,
    unsaved,
    edits,
    edit,
    flush,
    save,
    /** Forget a text that is gone, with its edits. */
    discard,
    /** Forget every text and the answers still to come, as when the instance changes. */
    reset() {
      timers.clear()
      waiting.clear()
      saving.clear()
      copies.forget()
    },
  }
}
