import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetView } from '../../../../shared/assets'
import { connectSite, type SiteIndex } from './site-connection.ts'
import { SiteArchiveError } from '../../utils/files/site-preview.ts'

const origin = 'https://site.preview.example'
const asset = { id: 'a', updatedAt: 1 } as AssetView

/** A frame whose shell records what the page sends it, and the page's window it announces on. */
function fixture(reads: Array<Promise<SiteIndex>>) {
  const sent: Array<{ message: { type: string; entry: string }; ports: MessagePort[] }> = []
  const shell = {
    postMessage(message: { type: string; entry: string }, target: string, ports: MessagePort[]) {
      assert.equal(target, origin)
      sent.push({ message, ports })
    },
  }
  const frame = {
    contentWindow: shell as unknown as Window,
    src: `${origin}/__canvas__/shell.html`,
  }
  const events = new EventTarget()
  const session = connectSite(frame, origin, { asset, title: 'Site' }, () => reads.shift()!, events)
  const announce = (from: unknown = shell) =>
    events.dispatchEvent(
      Object.assign(new Event('message'), {
        source: from,
        origin,
        data: { type: 'canvas-site:ready' },
      }),
    )
  return { session, sent, announce }
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)))
  return { promise, resolve, reject }
}
const index = (entry: string): SiteIndex => ({ entry, files: new Map() })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test('a read that fails for an earlier load leaves the latest load to finish', async () => {
  const first = deferred<SiteIndex>(),
    second = deferred<SiteIndex>()
  const { session, sent, announce } = fixture([first.promise, second.promise])
  announce()
  // A retry loads the shell again, which reads the site again.
  session.retry()
  announce()
  first.reject(new SiteArchiveError('unreadable'))
  await settle()
  assert.deepEqual(session.state.value, { status: 'loading' }, 'the stale failure is not reported')
  second.resolve(index('/index.html'))
  await settle()
  assert.equal(sent.length, 1, 'only the latest load gets a port')
  assert.equal(sent[0]!.message.entry, '/index.html')
  assert.equal(sent[0]!.ports.length, 1)
  session.dispose()
  for (const { ports } of sent) ports[0]!.close()
})

test('the latest load reports its own failure, and a reload during a read keeps one port', async () => {
  const failing = deferred<SiteIndex>()
  const broken = fixture([failing.promise])
  broken.announce()
  failing.reject(new SiteArchiveError('large'))
  await settle()
  assert.deepEqual(broken.session.state.value, { status: 'failed', reason: 'large' })
  broken.session.dispose()

  const read = deferred<SiteIndex>()
  const { session, sent, announce } = fixture([read.promise])
  announce()
  announce()
  // A message from anything but the frame's own shell is no load.
  announce({})
  read.resolve(index('/docs/a b.html'))
  await settle()
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.message.entry, '/docs/a%20b.html')
  session.dispose()
  sent[0]!.ports[0]!.close()
})

test("a folder's page or listing answers as the request asks, and a file its bytes", async () => {
  const bytes = (text: string) => async () => new TextEncoder().encode(text).buffer as ArrayBuffer
  const site: SiteIndex = {
    entry: '/index.html',
    files: new Map([
      ['index.html', { size: 5, modified: 10, read: bytes('<p>a') }],
      ['docs/a.md', { size: 3, modified: 20, read: bytes('# a') }],
    ]),
  }
  const { session, sent, announce } = fixture([Promise.resolve(site)])
  announce()
  await settle()
  const port = sent[0]!.ports[0]!
  const ask = (path: string, dirView: boolean) =>
    new Promise<Record<string, unknown>>((resolve) => {
      port.onmessage = ({ data }) => resolve(data as Record<string, unknown>)
      port.postMessage({ type: 'fetch', id: 1, path, dirView })
    })
  const page = await ask('/', false)
  assert.equal(page.contentType, 'text/html; charset=utf-8')
  assert.equal(new TextDecoder().decode(page.body as ArrayBuffer), '<p>a')
  const listed = await ask('/', true)
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.listing, {
    path: '',
    entries: [
      { name: 'docs', folder: true, modified: 20 },
      { name: 'index.html', folder: false, size: 5, modified: 10 },
    ],
  })
  assert.deepEqual((await ask('/docs', true)).location, '/docs/?force_dir_view=1')
  assert.equal((await ask('/missing/', false)).status, 404)
  session.dispose()
  port.close()
})

test('the shell reports where the site is, and the page moves its history', async () => {
  const { session, sent, announce } = fixture([Promise.resolve(index('/index.html'))])
  announce()
  await settle()
  const port = sent[0]!.ports[0]!
  assert.equal(session.location.value, undefined, 'nothing is known before the shell says')
  port.postMessage({ type: 'location', path: '/docs/?a=1', canBack: true, canForward: false })
  await settle()
  assert.deepEqual(session.location.value, {
    type: 'location',
    path: '/docs/?a=1',
    canBack: true,
    canForward: false,
  })
  const moves: unknown[] = []
  port.onmessage = ({ data }) => moves.push(data)
  session.back()
  session.forward()
  session.reload()
  await settle()
  assert.deepEqual(moves, [{ type: 'back' }, { type: 'forward' }, { type: 'reload' }])
  session.dispose()
  port.close()
})
