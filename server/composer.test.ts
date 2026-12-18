import { createTestNote } from './test-note.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AssetStore } from './assets.ts'
import { Store, type Canvas, type Connection, type Runtime } from './state.ts'
import { createApp } from './app.ts'
import { UploadService } from './uploads.ts'
import { sendComposer } from './composer-send.ts'
import type { TerminalManager } from './terminals.ts'
import type { RuntimeResource } from './runtimes.ts'
import { divider } from '../shared/sections.ts'
import type { PasteSegment } from '../shared/paste.ts'
import { blobFile } from './test-blobs.ts'
import { testCanvasId, testConnectionId, testRuntimeId } from './test-ids.ts'
import { connectionRuntime } from './state.ts'

class FakeSocket {
  readyState = 1
  messages: Record<string, unknown>[] = []
  send(value: object) {
    this.messages.push(JSON.parse(JSON.stringify(value)))
  }
}

/** Ordered writes carry their page and sequence number. */
let writes = 0
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-composer-')),
    store = new Store(join(root, 'canvas.db'))
  const assets = new AssetStore(root, store)
  store.addSession('fixture')
  const owner = store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Fixture',
    transport: 'local',
  })
  const runtime: Runtime = {
    id: testRuntimeId(),
    connectionId: owner.id,
    name: 'herdr',
    runtime: 'herdr',
  }
  store.put('runtime', runtime)
  const connection = connectionRuntime(owner, runtime)
  const target = { runtimeId: connection.id, windowId: 'window-a' }
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    { assets },
  )
  const pasted: string[][] = [],
    written = new Map<string, Buffer>()
  const terminals = {
    captureFilePaste: async () => async (segments: readonly PasteSegment[]) => {
      pasted.push(segments.map((segment) => segment.text))
    },
  } as unknown as TerminalManager
  const uploads = new UploadService(terminals, {
    write: async (_source, file, bytes) => {
      const chunks: Buffer[] = []
      for await (const chunk of bytes) chunks.push(Buffer.from(chunk))
      const path = `/inbox/${written.size}_${file.name}`
      written.set(path, Buffer.concat(chunks))
      return path
    },
    remove: async () => {},
    resources: async () =>
      ({
        id: connection.id,
        runtime: connection.runtime,
        name: connection.name,
        readAt: 0,
        readSequence: 0,
        status: 'online',
        spaces: [
          {
            id: 'space',
            name: 'Space',
            windows: [{ id: 'window-a', name: 'a', panes: [], status: 'unknown' }],
          },
        ],
      }) as unknown as RuntimeResource,
  })
  t.after(async () => {
    await uploads.closeAll()
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const request = (path: string, init: RequestInit = {}) =>
    app.request(
      `http://canvas.test/api/runtimes/${connection.id}/windows/window-a/composer${path}`,
      {
        ...init,
        headers: {
          Authorization: 'Bearer fixture',
          'Content-Type': 'application/json',
          'Canvas-Write': `test.${++writes}`,
          ...init.headers,
        },
      },
    )
  const upload = async (name = 'log.txt', body = 'abc') => {
    const response = await request(`/files?filename=${name}&size=${Buffer.byteLength(body)}`, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/octet-stream' },
    })
    assert.equal(response.status, 201)
    return (await response.json()) as { id: string }
  }
  const edit = async (content: string) =>
    (
      await request('', {
        method: 'PATCH',
        body: JSON.stringify({ base: store.composer(target)?.content ?? '', content }),
      })
    ).json()
  const send = async (id = 'send', offset = 0) => {
    const socket = new FakeSocket(),
      composer = store.composer(target)!
    await sendComposer(
      store,
      assets,
      uploads,
      connection.id,
      'window-a',
      socket as never,
      'fixture',
      {
        id,
        offset,
        composer: composer.id,
        version: composer.version,
      },
    )
    return socket.messages
  }
  return {
    root,
    store,
    assets,
    owner,
    connection,
    target,
    app,
    pasted,
    written,
    upload,
    edit,
    send,
    request,
  }
}
const token = (id: string) => `￼${id}￼`

test('a composer is a window-owned note shared through state and released when empty', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(f.store.snapshot().composers, {})
  const view = await f.edit('hello')
  assert.equal(view.content, 'hello')
  assert.equal(view.version, 1)
  assert.equal(f.store.snapshot().composers[`${f.connection.id}/window-a`]?.content, 'hello')
  assert.equal((await f.edit('hello')).version, 1, 'an unchanged draft is not a new version')
  await f.edit('')
  assert.deepEqual(f.store.snapshot().composers, {}, 'an empty draft without files is removed')
  assert.equal(
    (
      await f.app.request(`http://canvas.test/api/runtimes/${randomUUID()}/windows/w/composer`, {
        method: 'PATCH',
        body: JSON.stringify({ content: 'x' }),
        headers: {
          Authorization: 'Bearer fixture',
          'Content-Type': 'application/json',
          'Canvas-Write': `test.${++writes}`,
        },
      })
    ).status,
    404,
  )
})

test('composer attachments survive garbage collection, link into notes without copies and close with the window', async (t) => {
  const f = await fixture(t),
    asset = await f.upload()
  await f.edit(`see ${token(asset.id)}`)
  assert(
    f.store.attachmentReferenced(asset.id),
    'a composer owns its attachment without any canvas',
  )
  await f.edit('cut away')
  assert(f.store.attachmentReferenced(asset.id), 'a cut attachment stays available for pasting')
  const note = createTestNote(f.store)
  const canvas = f.store.put<Canvas>('canvas', { id: testCanvasId(), name: 'A', nodes: [note] })
  const stored = f.store.attachment(asset.id)!
  const [inNote] = f.store.referenceNoteFiles(note.id, [stored])!
  assert.equal(inNote!.hash, stored.hash, 'pasting into a note links the same bytes')
  const linked = await (
    await f.request('/file-references', {
      method: 'POST',
      body: JSON.stringify({ files: [{ hash: stored.hash, filename: stored.filename }] }),
    })
  ).json()
  assert.equal(linked[0].hash, stored.hash)
  f.store.removeWindowReferences(f.connection, ['window-a'])
  assert.equal(f.store.composer(f.target), undefined)
  assert(f.store.attachmentReferenced(inNote!.id), 'the note keeps its own reference')
  f.store.remove('canvas', canvas.id)
  assert(f.store.attachmentReferenced(inNote!.id))
  f.store.remove('note', note.id)
  assert(!f.store.attachmentReferenced(inNote!.id))
})

test('sending keeps file references for editor undo until the window closes', async (t) => {
  const f = await fixture(t),
    log = await f.upload('error.log', 'boom'),
    kept = await f.upload('kept.txt', 'k')
  await f.edit(`check ${token(log.id)} and ${token(log.id)}\nnow`)
  const messages = await f.send()
  assert.equal(messages.at(-1)?.state, 'completed')
  assert.deepEqual(f.pasted, [
    ['check ', "'/inbox/0_error.log'", ' and ', "'/inbox/0_error.log'", '\nnow'],
  ])
  assert.deepEqual([...f.written.values()].map(String), ['boom'])
  const after = f.store.composer(f.target)!
  assert.equal(after.content, '')
  await f.assets.collect()
  assert.deepEqual(
    f.store.noteAttachments(after.id).map((file) => file.id),
    [log.id, kept.id],
  )
  await f.edit(`check ${token(log.id)}`)
  assert.equal(f.pasted.length, 1)
  f.store.removeWindowReferences(f.connection, ['window-a'])
  assert(!f.store.attachmentReferenced(log.id))
})

test('only the current section is pasted and its shared attachment survives a restore', async (t) => {
  const f = await fixture(t),
    file = await f.upload()
  const text = token(file.id),
    source = ['private', divider, text, divider, text].join('\n')
  await f.edit(source)
  await f.send('middle', source.indexOf(text))
  assert.deepEqual(f.pasted, [["'/inbox/0_log.txt'"]])
  assert.equal(f.store.composer(f.target)?.content, ['private', divider, text].join('\n'))
  assert.equal(f.store.currentComposer(f.target).attachments.length, 1)
  await f.edit(source)
  assert.equal(f.pasted.length, 1)
})

test('a draft changed on another device or emptied is never sent', async (t) => {
  const f = await fixture(t)
  await f.edit('first')
  const composer = f.store.composer(f.target)!
  await f.edit('second')
  const socket = new FakeSocket()
  await sendComposer(
    f.store,
    f.assets,
    new UploadService({} as TerminalManager),
    f.connection.id,
    'window-a',
    socket as never,
    'fixture',
    { id: 'stale', composer: composer.id, version: composer.version, offset: 0 },
  )
  assert.equal(socket.messages.at(-1)?.state, 'failed')
  assert.deepEqual(f.pasted, [])
  assert.equal(f.store.composer(f.target)?.content, 'second')
  await f.edit('  ')
  assert.equal((await f.send('blank')).at(-1)?.error, 'draftEmpty')
})

test('attachment-only drafts paste as separate paths like a native drop', async (t) => {
  const f = await fixture(t),
    a = await f.upload('a.txt', 'a'),
    b = await f.upload('b.txt', 'b')
  await f.edit(`${token(a.id)}\n${token(b.id)}`)
  assert.equal((await f.send()).at(-1)?.state, 'completed')
  assert.deepEqual(f.pasted, [["'/inbox/0_a.txt'", ' ', "'/inbox/1_b.txt'"]])
  assert.equal(f.store.currentComposer(f.target).content, '')
})

test('a closed window rejects late draft writes and uploads, and connection removal releases composer files', async (t) => {
  const f = await fixture(t),
    asset = await f.upload()
  await f.edit(`x ${token(asset.id)}`)
  f.store.removeWindowReferences(f.connection, ['window-a'])
  assert.equal(
    (await f.request('', { method: 'PATCH', body: JSON.stringify({ base: '', content: 'late' }) }))
      .status,
    404,
  )
  assert.equal(
    (
      await f.request('/files?filename=late.txt&size=1', {
        method: 'POST',
        body: 'x',
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    ).status,
    404,
  )
  assert.deepEqual(f.store.snapshot().composers, {})
  assert(!f.store.attachmentReferenced(asset.id))
  const other = { runtimeId: f.connection.id, windowId: 'window-b' },
    kept = f.store.updateComposer(other, 'draft')
  assert(kept.id)
  f.store.remove('runtime', f.connection.id)
  assert.equal(f.store.composer(other), undefined)
})

test('a draft edited during delivery is pasted once but not cleared, and missing bytes stop before pasting', async (t) => {
  const f = await fixture(t),
    asset = await f.upload('a.txt', 'a')
  await f.edit(`send ${token(asset.id)}`)
  const composer = f.store.composer(f.target)!,
    socket = new FakeSocket()
  const uploads = new UploadService(
    {
      captureFilePaste: async () => async (segments: readonly PasteSegment[]) => {
        f.store.updateComposer(f.target, 'typed during delivery')
        f.pasted.push(segments.map((segment) => segment.text))
      },
    } as unknown as TerminalManager,
    {
      write: async () => '/inbox/a.txt',
      remove: async () => {},
      resources: async () =>
        ({
          ...f.connection,
          status: 'online',
          spaces: [
            {
              id: 's',
              name: 's',
              windows: [{ id: 'window-a', name: 'a', panes: [], status: 'unknown' }],
            },
          ],
        }) as unknown as RuntimeResource,
    },
  )
  t.after(() => uploads.closeAll())
  await sendComposer(
    f.store,
    f.assets,
    uploads,
    f.connection.id,
    'window-a',
    socket as never,
    'fixture',
    {
      id: 'race',
      offset: 0,
      composer: composer.id,
      version: composer.version,
    },
  )
  assert.equal(socket.messages.at(-1)?.state, 'completed')
  assert.equal(f.pasted.length, 1)
  assert.equal(f.store.composer(f.target)?.content, 'typed during delivery')
  assert(f.store.attachmentReferenced(asset.id), 'files stay with the newer draft')
  const missing = await f.upload('gone.txt', 'g')
  await f.edit(token(missing.id))
  await rm(blobFile(f.root, f.store.attachment(missing.id)!.hash))
  const failed = await f.send('missing')
  assert.equal(failed.at(-1)?.state, 'failed')
  assert.equal(f.pasted.length, 1, 'nothing is pasted without every file')
})
