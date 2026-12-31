import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { nextTick, ref } from 'vue'
import type { MountedTerminal } from './mounted-terminal.ts'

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
    if (text?.includes('import.meta.env')) {
      return {
        ...result,
        source: text.replaceAll('import.meta.env', '({ BASE_URL: "/" })'),
      }
    }
    return result
  },
})

const { useCapturedApp } = await import('./captured-app.ts')
const { closeTrustedPreview, trustedPreviewRequest } = await import('../files/trusted-preview.ts')

function fixture(options: { preview?: 'static'; url?: string } = {}) {
  const app = ref({
    id: 'app-1',
    title: 'App',
    url: options.url ?? 'http://localhost/app',
    visible: false,
    ...(options.preview ? { preview: options.preview } : {}),
  })
  const appShowing = ref(false)
  let focused = 0,
    terminalFocused = 0
  const terminal = ref({ focus: () => terminalFocused++ })
  const mounted = { app, appShowing, terminal } as unknown as MountedTerminal
  const captured = useCapturedApp('term-1', mounted, () => focused++)
  return {
    app,
    appShowing,
    captured,
    focused: () => focused,
    terminalFocused: () => terminalFocused,
  }
}

test('returning to a trusted app focuses its content once it shows', async () => {
  const f = fixture()
  f.captured.show()
  f.appShowing.value = true
  await nextTick()
  assert.equal(f.focused(), 1)
})

test('hidden or replaced apps do not take focus when a show settles', async () => {
  const hidden = fixture()
  hidden.captured.show()
  await nextTick()
  assert.equal(hidden.focused(), 0, 'the card did not show the app')

  const replaced = fixture()
  replaced.captured.show()
  replaced.app.value = { ...replaced.app.value, id: 'app-2' }
  replaced.appShowing.value = true
  await nextTick()
  assert.equal(replaced.focused(), 0, 'the app changed before it settled')
})

test('trust confirmation shows and focuses the app; cancellation does not', async () => {
  const f = fixture({ preview: 'static' })
  f.captured.show()
  assert.ok(trustedPreviewRequest.value, 'the trust prompt is open')
  closeTrustedPreview()
  await nextTick()
  assert.equal(f.focused(), 0)

  f.captured.show()
  closeTrustedPreview(true)
  f.appShowing.value = true
  await nextTick()
  assert.equal(f.focused(), 1)
})

test('returning to the terminal focuses it once the app has hidden', async () => {
  const f = fixture()
  f.appShowing.value = true
  const hiding = f.captured.hide()
  f.appShowing.value = false
  await hiding
  assert.equal(f.terminalFocused(), 1)
})
