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

const { logoutRequest } = await import('./session.ts')

test('logoutRequest runs local signOut in finally even when server logout fails', async () => {
  let signedOut = 0
  await assert.rejects(
    () =>
      logoutRequest(
        () => true,
        () => {
          signedOut++
        },
        {
          request: async () => {
            throw new Error('network down')
          },
          captureContext: () => () => true,
        },
      ),
    /network down/,
  )
  assert.equal(signedOut, 1)
})

test('logoutRequest skips request and signOut when canLeave returns false', async () => {
  let requested = 0
  let signedOut = 0
  await logoutRequest(
    () => false,
    () => {
      signedOut++
    },
    {
      request: async () => {
        requested++
      },
      captureContext: () => () => true,
    },
  )
  assert.equal(requested, 0)
  assert.equal(signedOut, 0)
})

test('logoutRequest does not signOut if API context changed before completion', async () => {
  let current = true
  let signedOut = 0
  await logoutRequest(
    () => true,
    () => {
      signedOut++
    },
    {
      request: async () => {
        current = false
      },
      captureContext: () => () => current,
    },
  )
  assert.equal(signedOut, 0)
})
