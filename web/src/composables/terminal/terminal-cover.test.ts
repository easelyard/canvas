import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, reactive, ref, shallowRef } from 'vue'
import type { TerminalData } from '../../api/types.ts'
import type { MountedTerminal } from './mounted-terminal.ts'
import { initialStatus, type TerminalStatus } from './terminal-session.ts'
import { useTerminalCover } from './terminal-cover.ts'

function makeMounted(overrides: { closed?: boolean; kept?: boolean; connected?: boolean } = {}) {
  const status = shallowRef<TerminalStatus>(initialStatus())
  const connected = ref(overrides.connected ?? false)
  const closed = ref(overrides.closed ?? false)
  const kept = ref(overrides.kept ?? false)
  const elsewhere = ref(false)
  const appShowing = ref(false)
  return {
    mounted: {
      status,
      adopted: false,
      connected,
      closed,
      kept,
      elsewhere,
      appShowing,
    } as unknown as MountedTerminal,
    status,
    connected,
    closed,
    kept,
  }
}

const data = { terminalId: 'term-1', focus: false, available: true } as TerminalData

test('useTerminalCover shows loading instead of unavailable while workspace is discovering', () => {
  const scope = effectScope()
  try {
    const { mounted, kept, closed } = makeMounted({ kept: false, closed: false })
    const discovering = ref(true)
    const cover = scope.run(() => useTerminalCover(mounted, () => data, discovering))!

    assert.equal(cover.state.value, 'loading')
    assert.equal(cover.firstFrame.value, true)

    // Once discovery completes and the terminal is still absent, it becomes unavailable.
    discovering.value = false
    assert.equal(cover.state.value, 'unavailable')

    // If discovery finds the terminal (kept=true), it stays in loading until screenReady.
    kept.value = true
    assert.equal(cover.state.value, 'loading')

    // Closed always takes precedence over discovering.
    kept.value = false
    discovering.value = true
    closed.value = true
    assert.equal(cover.state.value, 'closed')
  } finally {
    scope.stop()
  }
})

function connectedCard() {
  const card = makeMounted({ kept: true, connected: true })
  card.status.value = { ...initialStatus(), status: 'connected', screenReady: true }
  const info = reactive({ ...data, available: true })
  return { ...card, info }
}

test('a brief loss holds the last frame under the interrupted cover and recovers silently', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  try {
    const { mounted, status, connected, kept, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    assert.equal(cover.state.value, undefined)

    connected.value = false
    kept.value = false
    info.available = false
    status.value = { ...status.value, status: 'disconnected', error: 'lost' }
    assert.equal(cover.state.value, 'loading')
    assert.equal(cover.firstFrame.value, false)
    assert.equal(cover.kept.value, true)
    assert.equal(cover.status.value.status, 'connecting')
    assert.equal(cover.status.value.linkDoubt, true)
    assert.equal(cover.status.value.retryAttempt, undefined)

    t.mock.timers.tick(999)
    assert.equal(cover.status.value.status, 'connecting')
    connected.value = true
    kept.value = true
    info.available = true
    status.value = { ...status.value, status: 'connected', error: undefined }
    t.mock.timers.tick(500)
    assert.equal(cover.state.value, undefined)
    assert.equal(cover.status.value.status, 'connected')
  } finally {
    scope.stop()
  }
})

test('a sustained loss becomes disconnected and automatic retries keep that presentation', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  try {
    const { mounted, status, connected, kept, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    connected.value = false
    kept.value = false
    info.available = false
    status.value = { ...status.value, status: 'disconnected', error: 'lost' }
    t.mock.timers.tick(1000)
    assert.equal(cover.state.value, 'unavailable')
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.error, 'lost')

    // An automatic retry is under way, and the runtime still counts as reconnecting.
    kept.value = true
    status.value = {
      ...status.value,
      status: 'connecting',
      error: undefined,
      retryAttempt: 1,
      linkDoubt: false,
    }
    assert.equal(cover.state.value, 'unavailable', 'no reconnecting cover replaces disconnected')
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.retryAttempt, undefined)

    status.value = { ...status.value, status: 'disconnected', error: 'again' }
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.error, 'again')
    assert.equal(cover.state.value, 'unavailable')

    connected.value = true
    kept.value = true
    info.available = true
    status.value = {
      ...status.value,
      status: 'connected',
      error: undefined,
      screenReady: true,
    }
    assert.equal(cover.state.value, undefined)
    assert.equal(cover.status.value.status, 'connected')
  } finally {
    scope.stop()
  }
})

test('a retry arriving during the grace stays interrupted and then latches disconnected', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  try {
    const { mounted, status, connected, kept, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    connected.value = false
    kept.value = true
    info.available = false
    status.value = { ...status.value, status: 'disconnected', error: 'lost' }
    status.value = {
      ...status.value,
      status: 'connecting',
      error: undefined,
      retryAttempt: 1,
      linkDoubt: false,
    }
    assert.equal(cover.state.value, 'loading')
    assert.equal(cover.status.value.status, 'connecting')
    assert.equal(cover.status.value.retryAttempt, undefined)
    assert.equal(cover.status.value.linkDoubt, true)
    t.mock.timers.tick(1000)
    assert.equal(cover.state.value, 'unavailable')
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.error, 'lost')
    assert.equal(cover.status.value.retryAttempt, undefined)
  } finally {
    scope.stop()
  }
})

test('a disconnected runtime that is still available keeps the disconnected bar', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  try {
    const { mounted, status, connected, kept, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    connected.value = false
    kept.value = true
    status.value = { ...status.value, status: 'disconnected', error: 'lost' }
    t.mock.timers.tick(1000)
    assert.equal(cover.state.value, undefined)
    assert.equal(cover.kept.value, true)
    assert.equal(cover.status.value.status, 'disconnected')
  } finally {
    scope.stop()
  }
})

test('an initial connection may show reconnecting, but a shown disconnection never does', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  try {
    const card = makeMounted({ kept: true })
    card.status.value = { ...initialStatus(), status: 'connecting', retryAttempt: 1 }
    const info = reactive({ ...data, available: false })
    const cover = scope.run(() => useTerminalCover(card.mounted, () => info))!
    assert.equal(cover.state.value, 'loading')
    assert.equal(cover.status.value.status, 'connecting')
    assert.equal(cover.status.value.retryAttempt, 1)

    card.kept.value = false
    card.status.value = { ...card.status.value, status: 'disconnected', error: undefined }
    assert.equal(cover.status.value.status, 'disconnected')
    card.kept.value = true
    card.status.value = {
      ...card.status.value,
      status: 'connecting',
      retryAttempt: 1,
      error: undefined,
    }
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.retryAttempt, undefined)
    assert.equal(cover.state.value, 'unavailable')
  } finally {
    scope.stop()
  }
})
