import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetView } from '../../../../shared/assets'
import type { SitePreviewManifest } from '../../../../shared/site-preview'
import { connectSite, type SitePayload } from './site-connection.ts'
import { SiteArchiveError } from '../../utils/files/site-preview.ts'

const origin = 'https://site.preview.example'
const asset = { id: 'a', updatedAt: 1 } as AssetView

const manifest = (version: string): Omit<SitePreviewManifest, 'complete'> => ({
  version,
  title: 'Site',
  kind: 'files',
  root: '',
  entry: '/index.html',
  total: 4,
  files: [],
})
const stream = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
const payload = (version: string, bytes?: Uint8Array): SitePayload => ({
  manifest: manifest(version),
  open: async () => (bytes ? { body: stream(bytes), size: bytes.length } : { body: null }),
})

/** A frame whose boot page records what the page sends it, and the page's window it announces on. */
function fixture(prepares: Array<() => Promise<SitePayload>>) {
  const sent: Array<{ message: Record<string, unknown>; ports?: MessagePort[] }> = []
  const boot = {
    postMessage(message: Record<string, unknown>, target: string, ports?: MessagePort[]) {
      assert.equal(target, origin)
      sent.push({ message, ports })
    },
  }
  const frame = { contentWindow: boot as unknown as Window, src: `${origin}/__canvas__/boot.html` }
  const events = new EventTarget()
  const session = connectSite(frame, origin, { asset }, () => prepares.shift()!(), events)
  const announce = (from: unknown = boot) =>
    events.dispatchEvent(
      Object.assign(new Event('message'), {
        source: from,
        origin,
        data: { type: 'canvas-site:ready' },
      }),
    )
  return { session, sent, announce }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test('the boot page is handed the site its version names', async () => {
  const { session, sent, announce } = fixture([async () => payload('v1')])
  announce()
  await settle()
  // It hears that Canvas has it at once, then gets the site with a port of its own.
  assert.equal(sent.length, 2)
  assert.equal(sent[0]!.message.type, 'canvas-site:pending')
  assert.equal(sent[1]!.message.type, 'canvas-site:init')
  assert.equal((sent[1]!.message.manifest as { version: string }).version, 'v1')
  assert.equal(sent[1]!.ports!.length, 1)
  // A page that is not this frame's boot page is no load.
  announce({})
  await settle()
  assert.equal(sent.length, 2)
  session.dispose()
  sent[1]!.ports![0]!.close()
})

test('the ZIP travels in chunks, and the site says where it is', async () => {
  const bytes = new TextEncoder().encode('zip!')
  const { session, sent, announce } = fixture([async () => payload('v1', bytes)])
  announce()
  await settle()
  const port = sent[1]!.ports![0]!
  const received: Array<Record<string, unknown>> = []
  const all = new Promise<void>((resolve) => {
    port.onmessage = ({ data }) => {
      const message = data as Record<string, unknown>
      received.push(message)
      // One chunk in flight: this one is taken, so the next may come.
      if (message.type === 'canvas-site:chunk') port.postMessage({ type: 'canvas-site:ack' })
      if (received.length === 3) resolve()
    }
  })
  port.postMessage({ type: 'transfer' })
  await all
  assert.deepEqual(
    received.map((message) => message.type),
    ['canvas-site:size', 'canvas-site:chunk', 'canvas-site:end'],
  )
  assert.equal(received[0]!.total, 4)
  assert.equal(new TextDecoder().decode(received[1]!.body as ArrayBuffer), 'zip!')

  port.postMessage({ type: 'location', path: '/docs/?a=1', canBack: true, canForward: false })
  port.postMessage({ type: 'showing' })
  await settle()
  assert.deepEqual(session.state.value, { status: 'ready' })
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

test('a chunk goes only once the boot page has taken the one before it', async () => {
  const bytes = new TextEncoder().encode('zips')
  const two = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 2))
      controller.enqueue(bytes.subarray(2))
      controller.close()
    },
  })
  const { session, sent, announce } = fixture([
    async () => ({ manifest: manifest('v1'), open: async () => ({ body: two, size: 4 }) }),
  ])
  announce()
  await settle()
  const port = sent[1]!.ports![0]!
  const seen: string[] = []
  const chunks: ArrayBuffer[] = []
  port.onmessage = ({ data }) => {
    const message = data as Record<string, unknown>
    seen.push(message.type as string)
    if (message.type === 'canvas-site:chunk') chunks.push(message.body as ArrayBuffer)
  }
  const until = async (done: () => boolean) => {
    for (let tries = 0; !done() && tries < 200; tries++)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(done(), 'the transfer moved on')
  }
  port.postMessage({ type: 'transfer' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  // The first chunk waits untaken: the second is not sent after it.
  assert.deepEqual(seen, ['canvas-site:size', 'canvas-site:chunk'])
  port.postMessage({ type: 'canvas-site:ack' })
  await until(() => seen.length === 3)
  // The second waits too: nothing follows it but its own acknowledgement.
  assert.deepEqual(seen, ['canvas-site:size', 'canvas-site:chunk', 'canvas-site:chunk'])
  port.postMessage({ type: 'canvas-site:ack' })
  await until(() => seen.includes('canvas-site:end'))
  assert.deepEqual(
    chunks.map((chunk) => new TextDecoder().decode(chunk)),
    ['zi', 'ps'],
  )
  session.dispose()
  port.close()
})

test('a new version of the Asset is handed over, and a picked page opened', async () => {
  const { session, sent, announce } = fixture([
    async () => payload('v1'),
    async () => payload('v2'),
  ])
  announce()
  await settle()
  const port = sent[1]!.ports![0]!
  const received: Array<Record<string, unknown>> = []
  port.onmessage = ({ data }) => received.push(data as Record<string, unknown>)
  session.update({ ...asset, updatedAt: 2 } as AssetView, undefined)
  await settle()
  assert.equal(received.length, 1)
  assert.equal(received[0]!.type, 'update')
  assert.equal((received[0]!.manifest as { version: string }).version, 'v2')
  session.update({ ...asset, updatedAt: 2 } as AssetView, '/docs/a b.html')
  await settle()
  // The page travels as it is named; the boot page writes it into an address once (siteUrl).
  assert.deepEqual(received[1], { type: 'open', entry: '/docs/a b.html' })
  session.dispose()
  port.close()
})

test('an Asset that cannot be read says why', async () => {
  const { session, announce } = fixture([
    async () => {
      throw new SiteArchiveError('large')
    },
  ])
  announce()
  await settle()
  assert.deepEqual(session.state.value, {
    status: 'failed',
    reason: 'large',
    detail: 'Site archive large',
  })
  session.dispose()
})
