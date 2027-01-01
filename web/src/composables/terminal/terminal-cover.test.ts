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

test('a card keeps its frame under the reconnecting cover and returns to it', () => {
  const scope = effectScope()
  try {
    const { mounted, status, connected, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    assert.equal(cover.state.value, undefined)

    connected.value = false
    status.value = { ...status.value, status: 'connecting', retryAttempt: 1 }
    assert.equal(cover.state.value, 'loading')
    assert.equal(cover.firstFrame.value, false)
    assert.equal(cover.kept.value, true)
    assert.equal(cover.status.value.retryAttempt, 1)

    connected.value = true
    status.value = { ...status.value, status: 'connected', retryAttempt: undefined }
    assert.equal(cover.state.value, undefined)
  } finally {
    scope.stop()
  }
})

test('a disconnected card keeps its frame with the strip while its window is available', () => {
  const scope = effectScope()
  try {
    const { mounted, status, connected, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    connected.value = false
    status.value = {
      ...status.value,
      status: 'disconnected',
      error: 'lost',
      retryAttempt: undefined,
    }
    assert.equal(cover.state.value, undefined)
    assert.equal(cover.kept.value, true)
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.error, 'lost')

    // A silent attempt keeps the disconnected presentation.
    status.value = { ...status.value, status: 'disconnected', error: undefined }
    assert.equal(cover.state.value, undefined)
    assert.equal(cover.status.value.status, 'disconnected')

    connected.value = true
    status.value = { ...status.value, status: 'connected', error: undefined, screenReady: true }
    assert.equal(cover.state.value, undefined)
    assert.equal(cover.status.value.status, 'connected')
  } finally {
    scope.stop()
  }
})

test('an unavailable disconnected card shows the connection panel', () => {
  const scope = effectScope()
  try {
    const { mounted, status, connected, kept, info } = connectedCard()
    const cover = scope.run(() => useTerminalCover(mounted, () => info))!
    connected.value = false
    kept.value = false
    info.available = false
    status.value = { ...status.value, status: 'disconnected', error: 'lost' }
    assert.equal(cover.state.value, 'unavailable')
    assert.equal(cover.status.value.status, 'disconnected')
    assert.equal(cover.status.value.error, 'lost')
  } finally {
    scope.stop()
  }
})

test('an initial connection shows the connecting label without an attempt number', () => {
  const scope = effectScope()
  try {
    const card = makeMounted({ kept: true })
    card.status.value = { ...initialStatus(), status: 'connecting' }
    const info = reactive({ ...data, available: false })
    const cover = scope.run(() => useTerminalCover(card.mounted, () => info))!
    assert.equal(cover.state.value, 'loading')
    assert.equal(cover.status.value.status, 'connecting')
    assert.equal(cover.status.value.retryAttempt, undefined)
    card.status.value = { ...card.status.value, retryAttempt: 2 }
    assert.equal(cover.status.value.retryAttempt, 2)
  } finally {
    scope.stop()
  }
})
