import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

if (typeof globalThis.window === 'undefined') {
  const location = {
    href: 'http://localhost/',
    origin: 'http://localhost',
    pathname: '/',
    search: '',
    hash: '',
  }
  Object.assign(globalThis, {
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

const { resolveTerminalLabel } = await import('./graph.ts')

const t = ((key: string) => key) as Parameters<typeof resolveTerminalLabel>[4]

test('resolveTerminalLabel avoids generic window/connection fallback while discovering', () => {
  assert.deepEqual(resolveTerminalLabel(undefined, undefined, false, false, t), {
    name: '',
    subtitle: '',
  })
  // Cached name is preserved during discovery without flashing a generic subtitle.
  assert.deepEqual(resolveTerminalLabel(undefined, 'build', false, false, t), {
    name: 'build',
    subtitle: '',
  })
})

test('resolveTerminalLabel falls back to generic labels once discovered or closed', () => {
  assert.deepEqual(resolveTerminalLabel(undefined, undefined, false, true, t), {
    name: 'app.window',
    subtitle: 'app.unknownConnection / app.space',
  })
  assert.deepEqual(resolveTerminalLabel(undefined, undefined, true, false, t), {
    name: 'app.closedWindow',
    subtitle: 'app.unknownConnection / app.space',
  })
  assert.deepEqual(
    resolveTerminalLabel(
      { window: { name: 'dev' }, listing: { name: 'local' }, space: { name: 'main' } },
      undefined,
      false,
      false,
      t,
    ),
    {
      name: 'dev',
      subtitle: 'local / main',
    },
  )
})
