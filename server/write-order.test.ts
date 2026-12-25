import { createTestNote } from './test-note.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ComposerView, NoteNode } from './model.ts'
import { Store } from './state.ts'
import { divider } from '../shared/sections.ts'
import type { StoredAnswer } from '../shared/state-version.ts'
import { WriteOrder, parseWriteMark, reconcileText } from './write-order.ts'
import { testCanvasId } from './test-ids.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'
import { testApp } from './test-app.ts'

const answer = async <Value>(response: Response) => (await response.json()) as StoredAnswer<Value>

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-write-order-'))
  const store = new Store(join(dir, 'canvas.db'))
  const app = testApp(store)
  store.access.addSession('test')
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const runtime = createTestRuntime(store, createTestConnection(store))
  const note = createTestNote(store, { title: 'A', content: 'A' })
  const canvas = store.canvases.save({
    id: testCanvasId(),
    name: 'Canvas',
    nodes: [note],
  })
  const terminalId = store.directory.register(runtime.id, 'space', 'window', 'W')
  let changes = 0
  store.on('change', () => changes++)
  /** `mark` is the page and the sequence number of its write; none sends no header. */
  const patch = (path: string, body: unknown, mark?: string) =>
    app.request(`http://localhost${path}`, {
      method: 'PATCH',
      headers: {
        Host: 'localhost',
        Authorization: 'Bearer test',
        'Content-Type': 'application/json',
        ...(mark ? { 'Canvas-Write': mark } : {}),
      },
      body: JSON.stringify(body),
    })
  return {
    store,
    patch,
    noteId: note.id,
    notePath: `/api/notes/${note.id}`,
    canvas: `/api/canvases/${canvas.id}`,
    terminalId,
    composer: `/api/terminals/${terminalId}/composer`,
    note: () =>
      store.canvases
        .view(store.canvases.get(canvas.id)!)
        .nodes.find((node) => node.type === 'note')!,
    changes: () => changes,
  }
}

test('a note write that a newer one from its page overtook is acknowledged and ignored', async (t) => {
  const f = fixture(t),
    path = f.notePath
  assert.equal((await f.patch(path, { base: 'A', content: 'newer' }, 'page.2')).status, 200)
  const published = f.changes()
  const late = await f.patch(path, { base: 'A', content: 'older' }, 'page.1')
  assert.equal(late.status, 200, 'the page is not told its superseded write failed')
  assert.equal(f.note().content, 'newer')
  const { stored, state } = await answer<NoteNode>(late)
  assert.equal(stored.content, 'newer', 'the acknowledgement carries the stored note')
  assert.deepEqual(state, f.store.version, 'and names the state that shows it')
  assert.equal(f.changes(), published, 'nothing changed, so nothing is published')
  await f.patch(path, { base: 'newer', content: 'latest' }, 'page.3')
  assert.equal(f.note().content, 'latest')
})

test('note fields are ordered separately, so an overtaken write keeps what nothing newer replaced', async (t) => {
  const f = fixture(t),
    path = f.notePath
  await f.patch(path, { base: 'A', content: 'newer' }, 'page.2')
  await f.patch(path, { title: 'Title', base: 'A', content: 'older' }, 'page.1')
  assert.deepEqual([f.note().title, f.note().content], ['Title', 'newer'])
})

test('concurrent appends survive autosave, overlapping rewrites stay in separate sections', async (t) => {
  const f = fixture(t)
  const path = f.notePath
  await f.patch(path, { base: 'A', content: 'A\nextra' }, 'one.1')
  await f.patch(path, { base: 'A', content: 'draft' }, 'two.1')
  assert.equal(f.note().content, 'draft\nextra')
  await f.patch(path, { base: 'A', content: 'other' }, 'three.1')
  assert.equal(f.note().content, ['other', divider, 'draft', 'extra'].join('\n'))
  await f.patch(f.composer, { base: '', content: 'incoming' }, 'one.1')
  const response = await f.patch(f.composer, { base: '', content: 'private' }, 'two.1')
  assert.equal(
    (await answer<ComposerView>(response)).stored.content,
    ['private', divider, 'incoming'].join('\n'),
  )
})

test('a page that did not hear the answer to a write replaces it with the next', async (t) => {
  const f = fixture(t)
  await f.patch(f.notePath, { base: 'A', content: 'A b' }, 'page.1')
  await f.patch(f.notePath, { base: 'A', content: 'A b c' }, 'page.2')
  assert.equal(f.note().content, 'A b c')
  await f.patch(f.notePath, { base: 'A b c', content: 'A b c\npeer' }, 'other.1')
  await f.patch(f.notePath, { base: 'A', content: 'A b c d' }, 'page.3')
  assert.equal(f.note().content, 'A b c d\npeer')
  await f.patch(f.notePath, { base: 'A b c d\npeer', content: 'A' }, 'other.2')
  await f.patch(f.notePath, { base: 'A', content: 'A new' }, 'page.4')
  assert.equal(f.note().content, 'A new', 'a base that is stored again is the base')
  await f.patch(f.composer, { base: '', content: 'run' }, 'page.4')
  const cleared = await f.patch(f.composer, { base: '', content: '' }, 'page.5')
  assert.equal((await answer<ComposerView>(cleared)).stored.content, '')
})

for (const [name, kind, base, local, current, expected] of [
  [
    'a sent Composer section and an edit to another section',
    'composer',
    ['one', divider, 'two'].join('\n'),
    ['one', divider, 'two x'].join('\n'),
    'two',
    'two x',
  ],
  [
    'paragraphs edited on two devices',
    'note',
    'first\nlast',
    'my first\nlast',
    'first\nlast yours',
    'my first\nlast yours',
  ],
  [
    'two edits inside one line',
    'note',
    'first\nlast',
    'my first\nlast',
    'first!\nlast',
    ['my first', 'last', divider, 'first!', 'last'].join('\n'),
  ],
  [
    'lines appended at one point by both',
    'note',
    'first\nlast',
    'first\nlast\nmine',
    'first\nlast\ntheirs',
    'first\nlast\nmine\ntheirs',
  ],
  [
    'a line typed into the empty paragraph after a newline',
    'note',
    'A\n',
    'A\nx',
    'A\npeer',
    'A\nx\npeer',
  ],
  ['text typed into an empty note on two devices', 'note', '', 'mine', 'theirs', 'mine\ntheirs'],
  [
    'two drafts in an empty Composer',
    'composer',
    '',
    'private',
    'incoming',
    ['private', divider, 'incoming'].join('\n'),
  ],
  [
    'a line appended after another line was changed',
    'note',
    'a\nb',
    'A\nb\nX',
    'a\nb\npeer',
    'A\nb\nX\npeer',
  ],
  [
    'two lines changed on one side and a line appended on the other',
    'note',
    'a\nb\nc\nd',
    'A\nb\nC\nd',
    'a\nb\nc\nd\npeer',
    'A\nb\nC\nd\npeer',
  ],
  [
    'a line deleted before another line was changed',
    'note',
    'a\nb\nc\nd',
    'b\nC\nd',
    'a\nb\nc\nd\npeer',
    'b\nC\nd\npeer',
  ],
  [
    'lines deleted between two changes on one side',
    'note',
    'a\nb\nc\nd',
    'A\nc\nD',
    'a\nb\nc\nd\npeer',
    'A\nc\nD\npeer',
  ],
  [
    'an edit and a peer paragraph after a trailing newline',
    'note',
    'A\n',
    'A b\n',
    'A\nB',
    'A b\nB',
  ],
  [
    'paragraphs edited while both sides keep the trailing empty paragraph',
    'note',
    'A\nB\n',
    'A x\nB\n',
    'A\nB y\n',
    'A x\nB y\n',
  ],
  [
    'a paragraph appended after a trailing newline and an edit before it',
    'note',
    'A\nB\n',
    'A x\nB\n',
    'A\nB\nC',
    'A x\nB\nC',
  ],
  [
    'the same line inserted before a line one side also changed',
    'note',
    'a\nb',
    'a\nsame\nB',
    'a\nsame\nb',
    'a\nsame\nB',
  ],
  [
    'the same line inserted on both sides',
    'note',
    'a\nb',
    'a\nsame\nb',
    'a\nsame\nb\nX',
    'a\nsame\nb\nX',
  ],
  [
    'the same line inserted on both sides, one side twice',
    'note',
    'a\nb',
    'a\nx\nb',
    'a\nx\nx\nb',
    'a\nx\nx\nb',
  ],
  [
    'the same line inserted twice on the incoming side',
    'note',
    'a\nb',
    'a\nx\nx\nb',
    'a\nx\nb',
    'a\nx\nx\nb',
  ],
  [
    'different lines after the same insertion at one point',
    'note',
    'a\nb',
    'a\nx\ny\nb',
    'a\nx\nz\nb',
    ['a', 'x', 'y', 'b', divider, 'a', 'x', 'z', 'b'].join('\n'),
  ],
  [
    'the same line changed on both sides and another changed on one',
    'note',
    'a\nb\nc\nd',
    'A\nb\nc\nd',
    'A\nb\nc\nD',
    'A\nb\nc\nD',
  ],
  [
    'a retried append already stored with a peer paragraph after it',
    'note',
    'eggs',
    'eggs and',
    'eggs and\npeer',
    'eggs and\npeer',
  ],
  [
    'text typed on after a stored answer that was lost',
    'note',
    'eggs',
    'eggs and milk',
    'eggs and',
    'eggs and milk',
  ],
  [
    'text typed on from a stored answer',
    'note',
    'eggs',
    'eggs and',
    'eggs and milk',
    'eggs and milk',
  ],
] as const)
  test(`concurrent text: ${name}`, () => {
    assert.equal(reconcileText(kind, base, local, current), expected)
  })

test('text typed on after a lost answer survives a restore in a new page', async (t) => {
  const f = fixture(t)
  await f.patch(f.notePath, { base: 'A', content: 'A b' }, 'first.1')
  await f.patch(f.notePath, { base: 'A', content: 'A b c' }, 'second.1')
  assert.equal(f.note().content, 'A b c', 'the restored page continues what the first page stored')
})

test('a layout write that a newer one from its page overtook is acknowledged and ignored', async (t) => {
  const f = fixture(t),
    path = `${f.canvas}/layout`
  await f.patch(path, { nodes: [{ id: f.noteId, x: 200, y: 200 }] }, 'page.2')
  const published = f.changes()
  const late = await f.patch(path, { nodes: [{ id: f.noteId, x: 100, width: 400 }] }, 'page.1')
  assert.equal(late.status, 200)
  assert.deepEqual(
    [f.note().x, f.note().y, f.note().width],
    [200, 200, 400],
    'only the field nothing newer wrote is applied',
  )
  const again = await f.patch(path, { nodes: [{ id: f.noteId, x: 100 }] }, 'page.1')
  assert.equal(again.status, 200)
  assert.equal(f.note().x, 200)
  assert.equal(f.changes(), published + 1, 'a wholly superseded write publishes nothing')
})

test('a window size shared by two canvases is ordered across them', async (t) => {
  const f = fixture(t)
  const card = {
    id: f.terminalId,
    type: 'terminal' as const,
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  }
  const [a, b] = ['A', 'B'].map((name) =>
    f.store.canvases.save({ id: testCanvasId(), name, nodes: [{ ...card }] }),
  )
  await f.patch(`/api/canvases/${b!.id}/layout`, { nodes: [{ id: card.id, width: 700 }] }, 'page.2')
  const late = await f.patch(
    `/api/canvases/${a!.id}/layout`,
    { nodes: [{ id: card.id, x: 40, width: 600 }] },
    'page.1',
  )
  assert.equal(late.status, 200)
  assert.equal(f.store.canvases.windowSize(card.id).width, 700)
  assert.equal(f.store.canvases.get(a!.id)!.nodes[0]!.x, 40, 'positions stay per canvas')
})

test('a rejected write does not supersede the older one it overtook', async (t) => {
  const f = fixture(t),
    path = `${f.canvas}/layout`
  const conflict = await f.patch(
    path,
    { nodes: [{ id: f.noteId, x: 300, expected: { x: 999 } }] },
    'page.2',
  )
  assert.equal(conflict.status, 409)
  await f.patch(path, { nodes: [{ id: f.noteId, x: 100 }] }, 'page.1')
  assert.equal(f.note().x, 100)
})

test('a composer write that a newer one from its page overtook is acknowledged and ignored', async (t) => {
  const f = fixture(t)
  await f.patch(f.composer, { base: '', content: 'newer' }, 'page.2')
  const published = f.changes()
  const late = await f.patch(f.composer, { base: '', content: 'older' }, 'page.1')
  assert.equal(late.status, 200)
  const { stored } = await answer<ComposerView>(late)
  assert.deepEqual([stored.content, stored.version], ['newer', 1])
  assert.equal(f.changes(), published)
})

test('a write without a valid order is refused', async (t) => {
  const f = fixture(t)
  const writes = [
    [f.notePath, { content: 'unordered' }],
    [`${f.canvas}/layout`, { nodes: [{ id: f.noteId, x: 5 }] }],
    [f.composer, { content: 'unordered' }],
  ] as const
  for (const mark of [undefined, 'page', 'page.x', '.1', 'page.1.2'])
    for (const [path, body] of writes)
      assert.equal((await f.patch(path, body, mark)).status, 400, `${mark} ${path}`)
  assert.deepEqual([f.note().content, f.note().x], ['A', 0])
})

test('the order forgets the resources written longest ago', () => {
  const order = new WriteOrder(2),
    mark = (sequence: number) => ({ page: 'page', sequence })
  order.record(mark(5), 'a', ['content'])
  order.record(mark(6), 'b', ['content'])
  order.record(mark(7), 'a', ['title'])
  order.record(mark(8), 'c', ['content'])
  assert.deepEqual(order.fresh(mark(1), 'a', ['content', 'title', 'color']), ['color'])
  assert.deepEqual(order.fresh(mark(1), 'b', ['content']), ['content'], 'b was written first')
  assert.deepEqual(order.fresh(mark(8), 'c', ['content']), [], 'a repeated write is not newer')
  assert.deepEqual(order.fresh({ page: 'other', sequence: 1 }, 'c', ['content']), ['content'])
  assert.deepEqual(parseWriteMark('0f8fad5b-d9cb-469f-a165-70867728950e.12'), {
    page: '0f8fad5b-d9cb-469f-a165-70867728950e',
    sequence: 12,
  })
})
