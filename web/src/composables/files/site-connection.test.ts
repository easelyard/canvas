import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetView } from '../../../../shared/assets.ts'
import type { SitePreviewManifest } from '../../../../shared/site-preview.ts'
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
/** Port messages arrive in their own tasks: read what a page reports by polling, never by one tick. */
const until = async (check: () => boolean, message: string) => {
  for (let tries = 0; tries < 400; tries++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(message)
}

test('the boot page is handed the site its version names', async () => {
  const { session, sent, announce } = fixture([async () => payload('v1')])
  try {
    announce()
    await until(() => sent.length === 2, 'the boot page hears pending, then receives the site')
    // It hears that Canvas has it at once, then gets the site with a port of its own.
    assert.equal(sent[0]!.message.type, 'canvas-site:pending')
    assert.equal(sent[1]!.message.type, 'canvas-site:init')
    assert.equal((sent[1]!.message.manifest as { version: string }).version, 'v1')
    assert.equal(sent[1]!.ports!.length, 1)
    // A page that is not this frame's boot page is no load.
    announce({})
    await settle()
    assert.equal(sent.length, 2)
  } finally {
    session.dispose()
    sent[1]?.ports?.[0]?.close()
  }
})

test('the ZIP travels in chunks, and the site says where it is', async () => {
  const bytes = new TextEncoder().encode('zip!')
  const { session, sent, announce } = fixture([async () => payload('v1', bytes)])
  announce()
  await until(() => sent[1]?.ports?.length === 1, 'the site is handed to the boot page')
  const port = sent[1]!.ports![0]!
  try {
    const received: Array<Record<string, unknown>> = []
    port.onmessage = ({ data }) => {
      const message = data as Record<string, unknown>
      received.push(message)
      // One chunk in flight: this one is taken, so the next may come.
      if (message.type === 'canvas-site:chunk') port.postMessage({ type: 'canvas-site:ack' })
    }
    port.postMessage({ type: 'transfer' })
    await until(() => received.length === 3, 'the transfer reaches the page')
    assert.deepEqual(
      received.map((message) => message.type),
      ['canvas-site:size', 'canvas-site:chunk', 'canvas-site:end'],
    )
    assert.equal(received[0]!.total, 4)
    assert.equal(new TextDecoder().decode(received[1]!.body as ArrayBuffer), 'zip!')

    port.postMessage({ type: 'location', path: '/docs/?a=1', canBack: true, canForward: false })
    port.postMessage({ type: 'showing' })
    await until(() => session.state.value.status === 'ready', 'the site reports that it shows')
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
    await until(() => moves.length === 3, 'every navigation command reaches the page')
    assert.deepEqual(moves, [{ type: 'back' }, { type: 'forward' }, { type: 'reload' }])
  } finally {
    session.dispose()
    port.close()
  }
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
  await until(() => sent[1]?.ports?.length === 1, 'the site is handed to the boot page')
  const port = sent[1]!.ports![0]!
  try {
    const seen: string[] = []
    const chunks: ArrayBuffer[] = []
    port.onmessage = ({ data }) => {
      const message = data as Record<string, unknown>
      seen.push(message.type as string)
      if (message.type === 'canvas-site:chunk') chunks.push(message.body as ArrayBuffer)
    }
    port.postMessage({ type: 'transfer' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The first chunk waits untaken: the second is not sent after it.
    assert.deepEqual(seen, ['canvas-site:size', 'canvas-site:chunk'])
    port.postMessage({ type: 'canvas-site:ack' })
    await until(() => seen.length === 3, 'the second chunk follows the acknowledgement')
    // The second waits too: nothing follows it but its own acknowledgement.
    assert.deepEqual(seen, ['canvas-site:size', 'canvas-site:chunk', 'canvas-site:chunk'])
    port.postMessage({ type: 'canvas-site:ack' })
    await until(() => seen.includes('canvas-site:end'), 'the end follows the last acknowledgement')
    assert.deepEqual(
      chunks.map((chunk) => new TextDecoder().decode(chunk)),
      ['zi', 'ps'],
    )
  } finally {
    session.dispose()
    port.close()
  }
})

test('a new version of the Asset is handed over, and a picked page opened', async () => {
  const { session, sent, announce } = fixture([
    async () => payload('v1'),
    async () => payload('v2'),
  ])
  announce()
  await until(() => sent[1]?.ports?.length === 1, 'the site is handed to the boot page')
  const port = sent[1]!.ports![0]!
  try {
    const received: Array<Record<string, unknown>> = []
    port.onmessage = ({ data }) => received.push(data as Record<string, unknown>)
    session.update({ ...asset, updatedAt: 2 } as AssetView, undefined)
    await until(() => received.length >= 1, 'the new version reaches the page')
    assert.equal(received[0]!.type, 'update')
    assert.equal((received[0]!.manifest as { version: string }).version, 'v2')
    session.update({ ...asset, updatedAt: 2 } as AssetView, '/docs/a b.html')
    await until(() => received.length >= 2, 'the picked page reaches the page')
    // The page travels as it is named; the boot page writes it into an address once (siteUrl).
    assert.deepEqual(received[1], { type: 'open', entry: '/docs/a b.html' })
  } finally {
    session.dispose()
    port.close()
  }
})

test('an Asset that cannot be read says why', async () => {
  const { session, announce } = fixture([
    async () => {
      throw new SiteArchiveError('large')
    },
  ])
  try {
    announce()
    await until(() => session.state.value.status === 'failed', 'the failure is reported')
    assert.deepEqual(session.state.value, {
      status: 'failed',
      reason: 'large',
      detail: 'Site archive large',
    })
  } finally {
    session.dispose()
  }
})
