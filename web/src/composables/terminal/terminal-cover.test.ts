import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, ref, shallowRef } from 'vue'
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

const data = { terminalId: 'term-1', focus: false } as TerminalData

test('useTerminalCover shows loading instead of unavailable while workspace is discovering', () => {
  const scope = effectScope()
  try {
    const { mounted, kept, closed } = makeMounted({ kept: false, closed: false })
    const discovering = ref(true)
    const cover = scope.run(() => useTerminalCover(mounted, data, discovering))!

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
