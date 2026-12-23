import { afterEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { reconcileText } from '../../../../server/write-order.ts'
import type { NotePatch } from '../../api/types.ts'
import { AUTOSAVE_IDLE_MS } from '../../utils/autosave.ts'
import { pendingWrites } from '../pending-writes.ts'
import { createTextSaves, type TextEdit } from './text-saves.ts'

const settled = () => new Promise((resolve) => setImmediate(resolve))

/** A server with one note, whose answers come when the test lets them. */
function fixture(text = '') {
  const note = { title: '', content: text }
  const requests: { edit: TextEdit; keepalive: boolean; answer(): void; fail(): void }[] = []
  const saves = createTextSaves<{ content: string }>({
    write: (_id, edit, keepalive) =>
      new Promise((resolve, reject) => {
        requests.push({
          edit,
          keepalive,
          answer() {
            const { content, title } = edit.patch
            if (title !== undefined) note.title = title
            if (content !== undefined)
              note.content = reconcileText('note', edit.base!, content, note.content)
            resolve({ ...note })
          },
          fail: () => reject(new Error('offline')),
        })
      }),
    stored() {},
    owner: (id) => id,
  })
  return {
    note,
    requests,
    saves,
    type: (content: string, base: string) => saves.edit('note', { patch: { content }, base }),
    /** What each request carried. */
    sent: () => requests.map(({ edit }) => edit),
  }
}
const edited = (patch: NotePatch, base?: string): TextEdit => ({ patch, base })

afterEach(() => {
  mock.timers.reset()
  pendingWrites.reset()
})

test('an edit is sent once its typing pauses', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { type, sent } = fixture('A')
  type('Ab', 'A')
  type('Abc', 'Ab')
  mock.timers.tick(AUTOSAVE_IDLE_MS - 1)
  assert.deepEqual(sent(), [])
  mock.timers.tick(1)
  assert.deepEqual(sent(), [edited({ content: 'Abc' }, 'A')], 'made from the text first typed over')
})

test('text typed during a save follows it, made from the text the save carries', async () => {
  const { type, saves, requests, sent, note } = fixture('A')
  type('Ab', 'A')
  const first = saves.save('note')
  type('Abc', 'Ab')
  assert.equal(saves.unsaved('note')?.patch.content, 'Abc')
  const second = saves.save('note')
  assert.equal(requests.length, 1, 'one save at a time')
  note.content = 'A\npeer'
  requests[0]!.answer()
  assert.equal(await first, true)
  assert.equal(pendingWrites.status('note'), 'saving')
  await settled()
  requests[1]!.answer()
  assert.equal(await second, true)
  assert.deepEqual(sent(), [edited({ content: 'Ab' }, 'A'), edited({ content: 'Abc' }, 'Ab')])
  assert.equal(note.content, 'Abc\npeer')
  assert.equal(saves.unsaved('note'), undefined)
  assert.equal(pendingWrites.status('note'), 'saved')
})

test('a failed save keeps its fields below newer ones, and a retry sends both', async () => {
  const { type, saves, requests, note } = fixture('A')
  saves.edit('note', edited({ title: 'Plan' }))
  type('Ab', 'A')
  const saving = saves.save('note')
  type('Abc', 'Ab')
  requests[0]!.fail()
  assert.equal(await saving, false)
  assert.deepEqual(saves.unsaved('note'), edited({ title: 'Plan', content: 'Abc' }, 'A'))
  assert.equal(pendingWrites.status('note'), 'failed')
  note.content = 'A\npeer'
  pendingWrites.retry('note')
  requests[1]!.answer()
  await settled()
  assert.deepEqual(note, { title: 'Plan', content: 'Abc\npeer' })
  saves.reset()
})

test('a page hidden during a save sends a copy of everything unsaved, once', async () => {
  const { type, saves, requests, sent } = fixture('A')
  type('Ab', 'A')
  const saving = saves.save('note')
  type('Abc', 'Ab')
  pendingWrites.flush(true)
  pendingWrites.flush(true)
  assert.deepEqual(sent().slice(1), [edited({ content: 'Abc' }, 'A')])
  assert.equal(requests[1]!.keepalive, true)
  requests[1]!.fail()
  await settled()
  pendingWrites.flush(true)
  assert.equal(requests.length, 3, 'a copy that failed is sent again')
  requests[0]!.answer()
  await saving
  assert.equal(saves.unsaved('note')?.patch.content, 'Abc', 'the page still confirms the text')
  saves.reset()
})

test('an edit after a copy names the copy as made by this page', async () => {
  const { type, saves, requests, sent } = fixture('A')
  type('Ab', 'A')
  const first = saves.save('note')
  type('Abc', 'Ab')
  pendingWrites.flush(true)
  type('Abcd', 'Abc')
  requests[0]!.answer()
  await first
  void saves.save('note')
  assert.deepEqual(sent().slice(1), [
    edited({ content: 'Abc' }, 'A'),
    edited({ content: 'Abcd' }, 'A'),
  ])
  saves.reset()
})

test('a page hidden before a save sends the edit itself, and no copy of it', () => {
  const { type, saves, requests } = fixture('A')
  type('Ab', 'A')
  pendingWrites.flush(true)
  pendingWrites.flush(true)
  assert.deepEqual(
    requests.map(({ keepalive }) => keepalive),
    [true],
  )
  saves.reset()
})

test('an answer for an instance that was left changes nothing of the next one', async () => {
  const { type, saves, requests } = fixture('A')
  type('Ab', 'A')
  const failing = saves.save('note')
  saves.reset()
  pendingWrites.reset()
  requests[0]!.fail()
  assert.equal(await failing, true, 'nothing is left to store')
  assert.equal(pendingWrites.status('note'), undefined)
  type('Other', 'B')
  const late = saves.save('note')
  saves.reset()
  type('Newer', 'C')
  requests[1]!.answer()
  await late
  assert.deepEqual(saves.unsaved('note'), edited({ content: 'Newer' }, 'C'))
  saves.reset()
})
