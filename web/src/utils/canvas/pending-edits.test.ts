import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPendingEdits } from './pending-edits.ts'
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
const none = { layouts: [], notes: [], composers: [] }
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

test('pending notes, layout and composer drafts survive reload and remain bound to their original endpoint', () => {
  const session = storage(),
    drafts = createPendingEdits(session)
  drafts.save(
    'https://first.example',
    new Map([['canvas', new Map([['note', { x: 120 }]])]]),
    new Map([['note', { patch: { title: 'Plan', content: 'Latest' }, base: 'Stored' }]]),
    new Map([['terminal', { patch: { content: 'make' }, base: '' }]]),
  )
  const restored = createPendingEdits(session)
  assert.deepEqual(restored.read('https://other.example', canvases), none)
  assert.deepEqual(restored.read('https://first.example', canvases), {
    layouts: [['canvas', [['note', { x: 120 }]]]],
    notes: [['note', { patch: { title: 'Plan', content: 'Latest' }, base: 'Stored' }]],
    composers: [['terminal', { patch: { content: 'make' }, base: '' }]],
  })
  restored.save('https://first.example', new Map(), new Map(), new Map())
  assert.deepEqual(createPendingEdits(session).read('https://first.example', canvases), none)
})

test('missing cards are not recreated or sent to unrelated canvas identities', () => {
  const drafts = createPendingEdits(storage())
  drafts.save(
    'https://first.example',
    new Map([['gone', new Map([['note', { x: 120 }]])]]),
    new Map([['removed', { patch: { content: 'Draft' } }]]),
    new Map(),
  )
  assert.deepEqual(drafts.read('https://first.example', canvases), none)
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
  drafts.save(
    'https://first.example',
    new Map(),
    new Map([['note', { patch: { content: 'Draft' } }]]),
    new Map(),
  )
  assert.equal(drafts.read('https://first.example', canvases).notes[0]?.[1].patch.content, 'Draft')
})

test('a note draft survives the removal of its last card, but its geometry does not', () => {
  const session = storage()
  const draft = { patch: { content: 'Still editing' } }
  createPendingEdits(session).save(
    'https://first.example',
    new Map([['canvas', new Map([['note', { width: 700 }]])]]),
    new Map([['note', draft]]),
    new Map(),
  )
  assert.deepEqual(
    createPendingEdits(session).read('https://first.example', [], [{ id: 'note' }]),
    { ...none, notes: [['note', draft]] },
  )
})
