import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { initialStatus, type Session } from './terminal-session.ts'

if (typeof globalThis.window === 'undefined') {
  const location = {
    href: 'http://localhost/',
    origin: 'http://localhost',
    pathname: '/',
    search: '',
    hash: '',
  }
  Object.assign(globalThis, {
    __CANVAS_FRONTEND_BUILD__: { version: '1.0.0' },
    location,
    window: {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      location,
    },
    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    },
  })
}

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.vue')) {
      return { format: 'module', shortCircuit: true, source: 'export default {}' }
    }
    const result = nextLoad(url, context)
    const text =
      typeof result.source === 'string'
        ? result.source
        : result.source instanceof Uint8Array
          ? Buffer.from(result.source).toString('utf8')
          : undefined
    if (text?.includes('import.meta.env') || text?.includes('import.meta.glob')) {
      return {
        ...result,
        source: text
          .replaceAll('import.meta.env', '({ BASE_URL: "/" })')
          .replaceAll('import.meta.glob', '(() => ({}))'),
      }
    }
    return result
  },
})

const { disconnect, nonAsciiFontSample, painted } = await import('./terminal-stream.ts')

function makeSession(
  lines: { text: string | string[] }[][],
  loadFonts?: (font: string, text?: string) => Promise<FontFace[]>,
) {
  const host = {
    isConnected: true,
    ownerDocument: {
      fonts: loadFonts ? { load: loadFonts } : undefined,
      hidden: false,
      defaultView: null,
    },
  } as unknown as HTMLElement
  const session = {
    target: { runtimeId: 'r1', terminalId: 't1' },
    logId: 't1',
    state: { ...initialStatus(), status: 'connected' },
    listeners: new Set(),
    changed() {},
    mirror: { cols: 80, rows: 24, revision: 1, lines, detach() {} },
    painter: {
      metrics: { width: 8, height: 16 },
      element: { style: { fontFamily: '"Canvas Maple Mono NF CN", monospace' } },
      cursorBox: () => undefined,
      setGraphics() {},
      setMouseAreas() {},
    },
    surface: { ownerDocument: host.ownerDocument, style: {} },
    fontSize: 12,
    shown: -1,
    awaitingPaint: [],
    resuming: false,
    host,
    magnified: false,
    mobile: false,
    connectionRevision: 1,
    selectionRevision: 0,
    presentationRevision: 0,
    readGeneration: 0,
    touchpad: { cancel() {}, refresh() {} },
    uploads: { hasPending: false, disconnected() {} },
  } as unknown as Session
  return session
}

test('nonAsciiFontSample detects only code points above 0x2e7f', () => {
  assert.equal(nonAsciiFontSample([[{ text: 'hello world 123' }]]), '')
  assert.equal(nonAsciiFontSample([[{ text: ['é', '─', '•'] }]]), '')
  assert.equal(nonAsciiFontSample([[{ text: ['a', '中', '文', '中'] }]]), '中文')
  assert.equal(nonAsciiFontSample([[{ text: ['🚀'] }]]), '🚀')
})

test('painted marks ASCII first frame screenReady synchronously without awaiting document.fonts.load', () => {
  let loadCalls = 0
  const session = makeSession([[{ text: 'prompt$ ' }]], async () => {
    loadCalls++
    return []
  })
  painted(session, 1)
  assert.equal(session.state.screenReady, true)
  assert.equal(loadCalls, 0)
})

test('painted awaits document.fonts.load for non-ASCII (>0x2e7f) first frame before screenReady', async () => {
  let resolveFonts!: (faces: FontFace[]) => void
  const calls: { font: string; text?: string }[] = []
  const session = makeSession([[{ text: ['终', '端'] }]], (font, text) => {
    calls.push({ font, text })
    return new Promise((resolve) => {
      resolveFonts = resolve
    })
  })

  painted(session, 1)
  assert.equal(session.state.screenReady, undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.font, '12px "Canvas Maple Mono NF CN", monospace')
  assert.equal(calls[0]!.text, '终端')

  resolveFonts([])
  await setImmediate()
  assert.equal(session.state.screenReady, true)
})

test('painted fails open after 1500ms timeout when document.fonts.load hangs', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const session = makeSession([[{ text: ['汉'] }]], () => new Promise(() => {}))

  painted(session, 1)
  assert.equal(session.state.screenReady, undefined)

  t.mock.timers.tick(1499)
  await setImmediate()
  assert.equal(session.state.screenReady, undefined)

  t.mock.timers.tick(1)
  await setImmediate()
  assert.equal(session.state.screenReady, true)
})

test('painted fails open if document.fonts.load rejects and cancels on disconnect', async () => {
  const rejecting = makeSession([[{ text: ['字'] }]], () => Promise.reject(new Error('font fail')))
  painted(rejecting, 1)
  await setImmediate()
  assert.equal(rejecting.state.screenReady, true)

  let resolveFonts!: (faces: FontFace[]) => void
  const disconnected = makeSession(
    [[{ text: ['字'] }]],
    () =>
      new Promise((resolve) => {
        resolveFonts = resolve
      }),
  )
  painted(disconnected, 1)
  assert.equal(disconnected.state.screenReady, undefined)
  disconnect(disconnected)
  resolveFonts([])
  await setImmediate()
  assert.equal(disconnected.state.screenReady, undefined)
})
