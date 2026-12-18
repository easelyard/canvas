import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPendingEdits, mergeNoteEdits } from './pending-edits.ts'
import type { Canvas } from '../../api/types.ts'

const canvases: Canvas[] = [
  {
    id: 'canvas',
    name: 'Canvas',
    nodes: [
      {
        id: 'note',
        type: 'note',
        title: '',
        content: '',
        color: 'blue',
        x: 0,
        y: 0,
        width: 300,
        height: 200,
      },
    ],
  },
]
function storage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
}

test('pending notes and layout survive reload and remain bound to their original endpoint', () => {
  const session = storage(),
    drafts = createPendingEdits(session)
  drafts.save('https://first.example', new Map([['canvas', new Map([['note', { x: 120 }]])]]), [
    { id: 'note', patch: { title: 'In-flight', content: 'Earlier' } },
    { id: 'note', patch: { content: 'Latest' } },
  ])
  const restored = createPendingEdits(session)
  assert.deepEqual(restored.read('https://other.example', canvases), { layouts: [], notes: [] })
  assert.deepEqual(restored.read('https://first.example', canvases), {
    layouts: [['canvas', [['note', { x: 120 }]]]],
    notes: [{ id: 'note', patch: { title: 'In-flight', content: 'Latest' } }],
  })
  restored.save('https://first.example', new Map(), [])
  assert.deepEqual(createPendingEdits(session).read('https://first.example', canvases), {
    layouts: [],
    notes: [],
  })
})

test('missing cards are not recreated or sent to unrelated canvas identities', () => {
  const drafts = createPendingEdits(storage())
  drafts.save('https://first.example', new Map([['gone', new Map([['note', { x: 120 }]])]]), [
    { id: 'removed', patch: { content: 'Draft' } },
  ])
  assert.deepEqual(drafts.read('https://first.example', canvases), { layouts: [], notes: [] })
})

test('unavailable storage retains drafts in the same page', () => {
  const drafts = createPendingEdits({
    getItem() {
      throw new Error('blocked')
    },
    setItem() {
      throw new Error('quota')
    },
    removeItem() {
      throw new Error('blocked')
    },
  })
  drafts.save('https://first.example', new Map(), [{ id: 'note', patch: { content: 'Draft' } }])
  assert.equal(drafts.read('https://first.example', canvases).notes[0]?.patch.content, 'Draft')
})

test('a note draft survives the removal of its last card, but its geometry does not', () => {
  const session = storage()
  const draft = { id: 'note', patch: { content: 'Still editing' } }
  createPendingEdits(session).save(
    'https://first.example',
    new Map([['canvas', new Map([['note', { width: 700 }]])]]),
    [draft],
  )
  assert.deepEqual(
    createPendingEdits(session).read('https://first.example', [], [{ id: 'note' }]),
    { layouts: [], notes: [draft] },
  )
})

test('merged edits keep in-flight fields under newer ones for the same note', () => {
  assert.deepEqual(
    mergeNoteEdits([
      { id: 'note', patch: { title: 'In-flight', content: 'Earlier' } },
      { id: 'note', patch: { color: 'green' } },
      { id: 'note', patch: { content: 'Latest' } },
    ]),
    [{ id: 'note', patch: { title: 'In-flight', content: 'Latest', color: 'green' } }],
  )
})
