import { createTestNote } from './test-note.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Store, LayoutConflict, type Canvas } from './state.ts'
import { testCanvasId } from './test-ids.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

test('conditional layout is atomic and preserves concurrent note content and untouched geometry', () => {
  const store = new Store(':memory:')
  try {
    const runtimeId = createTestRuntime(store, createTestConnection(store)).id,
      terminalId = store.terminalId(runtimeId, 'window'),
      canvas = store.put<Canvas>('canvas', {
        id: testCanvasId(),
        name: 'Test',
        nodes: [
          {
            id: terminalId,
            type: 'terminal',
            runtimeId,
            spaceId: 'space',
            windowId: 'window',
            x: 0,
            y: 0,
            width: 500,
            height: 300,
          },
          createTestNote(store, {
            x: 10,
            y: 20,
            width: 300,
            height: 200,
            content: 'peer edit',
            color: 'blue',
          }),
        ],
      })
    const noteId = canvas.nodes[1]!.id
    const initial = store.windowSize(runtimeId, 'window')
    let events = 0
    store.on('change', () => {
      events++
      assert.equal(store.get<Canvas>('canvas', canvas.id)?.nodes[1]?.x, 80)
    })
    assert.throws(
      () =>
        store.applyLayout(canvas.id, [
          { id: terminalId, width: 700, expected: { width: initial.width } },
          { id: noteId, x: 80, expected: { x: 999 } },
        ]),
      LayoutConflict,
    )
    assert.deepEqual(store.windowSize(runtimeId, 'window'), initial)
    assert.equal(events, 0)
    const changes = [
      { id: terminalId, width: 700, expected: { width: initial.width } },
      { id: noteId, x: 80, expected: { x: 10 } },
    ]
    const result = store.applyLayout(canvas.id, changes)!
    assert.equal(events, 1)
    assert.equal(store.windowSize(runtimeId, 'window').width, 700)
    assert.deepEqual(result.nodes[1], { ...canvas.nodes[1], x: 80 })
    assert.equal(store.note(noteId)?.content, 'peer edit')
    assert.doesNotThrow(
      () => store.applyLayout(canvas.id, changes),
      'retry after lost acknowledgement is idempotent',
    )
    assert.throws(
      () => store.applyLayout(canvas.id, [{ id: 'removed', x: 9, expected: { x: 1 } }]),
      LayoutConflict,
    )
  } finally {
    store.close()
  }
})
