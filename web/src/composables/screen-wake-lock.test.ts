import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, ref } from 'vue'
import {
  keepScreenAwake,
  retryScreenWakeLock,
  screenWakeLockState as state,
  useScreenWakeLock,
} from './screen-wake-lock.ts'

class Lock extends EventTarget {
  released = false
  releases = 0
  async release() {
    this.releases++
    this.systemRelease()
  }
  systemRelease() {
    this.released = true
    this.dispatchEvent(new Event('release'))
  }
}
const requests: PromiseWithResolvers<Lock>[] = []
Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true } })
Object.defineProperty(navigator, 'wakeLock', {
  value: {
    request() {
      requests.push(Promise.withResolvers<Lock>())
      return requests.at(-1)!.promise
    },
  },
})

const settle = () => new Promise((resolve) => setImmediate(resolve))
async function start(t: TestContext) {
  requests.length = 0
  keepScreenAwake.value = true
  const authenticated = ref(true)
  const scope = effectScope()
  scope.run(() => useScreenWakeLock(authenticated))
  t.after(() => scope.stop())
  await settle()
  return {
    scope,
    async allow(value: boolean) {
      authenticated.value = value
      await settle()
    },
    async retry() {
      retryScreenWakeLock()
      await settle()
    },
    async grant(lock = new Lock()) {
      requests.at(-1)!.resolve(lock)
      await settle()
      return lock
    },
  }
}

test('one lock is held while the screen should stay awake', async (t) => {
  const page = await start(t)
  assert.equal(state.value, 'pending')
  await page.retry()
  const lock = await page.grant()
  assert.equal(state.value, 'active')
  await page.retry()
  assert.equal(requests.length, 1)
  keepScreenAwake.value = false
  await settle()
  assert.equal(lock.releases, 1)
  assert.equal(state.value, 'off')
})

test('a lock that comes after sign-out is given back', async (t) => {
  const page = await start(t)
  await page.allow(false)
  const lock = await page.grant()
  assert.equal(lock.releases, 1)
  assert.equal(state.value, 'off')
})

test('a late lock of an earlier request does not replace the present one', async (t) => {
  const page = await start(t)
  const earlier = requests[0]!
  await page.allow(false)
  await page.allow(true)
  const lock = await page.grant()
  const late = new Lock()
  earlier.resolve(late)
  await settle()
  assert.equal(late.releases, 1)
  assert.equal(lock.releases, 0)
  assert.equal(state.value, 'active')
})

test('a refusal stays until the user tries again', async (t) => {
  const page = await start(t)
  requests[0]!.reject(new Error('NotAllowedError'))
  await settle()
  assert.equal(state.value, 'denied')
  assert.equal(requests.length, 1)
  await page.retry()
  assert.equal(requests.length, 2)
  await page.grant()
  assert.equal(state.value, 'active')
})

test('a lock the system took back is asked for again only on request', async (t) => {
  const page = await start(t)
  const lock = await page.grant()
  lock.systemRelease()
  await settle()
  assert.equal(state.value, 'released')
  assert.equal(requests.length, 1)
  await page.retry()
  await page.grant()
  assert.equal(state.value, 'active')
})

test('a lock already taken back when it comes is not shown as active', async (t) => {
  const page = await start(t)
  const lock = new Lock()
  lock.systemRelease()
  await page.grant(lock)
  assert.equal(state.value, 'released')
})

test('leaving the page gives a held or a late lock back', async (t) => {
  const page = await start(t)
  const held = await page.grant()
  page.scope.stop()
  assert.equal(held.releases, 1)
  const next = await start(t)
  next.scope.stop()
  assert.equal((await next.grant()).releases, 1)
  assert.equal(state.value, 'off')
})
