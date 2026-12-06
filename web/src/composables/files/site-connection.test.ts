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
  const sent: Array<{ message: Record<string, unknown>; ports: MessagePort[] }> = []
  const boot = {
    postMessage(message: Record<string, unknown>, target: string, ports: MessagePort[]) {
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
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.message.type, 'canvas-site:init')
  assert.equal((sent[0]!.message.manifest as { version: string }).version, 'v1')
  assert.equal(sent[0]!.ports.length, 1)
  // A page that is not this frame's boot page is no load.
  announce({})
  await settle()
  assert.equal(sent.length, 1)
  session.dispose()
  sent[0]!.ports[0]!.close()
})

test('the ZIP travels in chunks, and the site says where it is', async () => {
  const bytes = new TextEncoder().encode('zip!')
  const { session, sent, announce } = fixture([async () => payload('v1', bytes)])
  announce()
  await settle()
  const port = sent[0]!.ports[0]!
  const received: Array<Record<string, unknown>> = []
  const all = new Promise<void>((resolve) => {
    port.onmessage = ({ data }) => {
      received.push(data as Record<string, unknown>)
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

test('a new version of the Asset is handed over, and a picked page opened', async () => {
  const { session, sent, announce } = fixture([
    async () => payload('v1'),
    async () => payload('v2'),
  ])
  announce()
  await settle()
  const port = sent[0]!.ports[0]!
  const received: Array<Record<string, unknown>> = []
  port.onmessage = ({ data }) => received.push(data as Record<string, unknown>)
  session.update({ ...asset, updatedAt: 2 } as AssetView, undefined)
  await settle()
  assert.equal(received.length, 1)
  assert.equal(received[0]!.type, 'update')
  assert.equal((received[0]!.manifest as { version: string }).version, 'v2')
  session.update({ ...asset, updatedAt: 2 } as AssetView, '/docs/a b.html')
  await settle()
  assert.deepEqual(received[1], { type: 'open', entry: '/docs/a%20b.html' })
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
