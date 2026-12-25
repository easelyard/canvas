// A machine whose CLI drives terminals through the automation service, and what its tests share.
import { setTimeout as sleep } from 'node:timers/promises'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { AutomationPreset } from '../shared/automation.ts'
import { connectFixture } from './test-connect.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

type RunOptions = [pane?: string | null, env?: NodeJS.ProcessEnv, stop?: AbortSignal]
interface StartOptions {
  name?: string
  preset?: AutomationPreset
  /** The pane it starts in; null for outside any. */
  pane?: string | null
}

/** A machine's `canvas automation`, with the commands most tests begin with. */
export async function automationFixture(t: TestContext) {
  const f = await connectFixture(t)
  const run = (args: string[], ...rest: RunOptions) => f.canvas(['automation', ...args], ...rest)
  const succeed = async (args: string[], pane?: string | null) => {
    const { code, stdout, stderr } = await run(args, pane)
    assert.equal(code, 0, stderr)
    return stdout.trim()
  }
  return {
    ...f,
    run,
    /** Starts a session, from the origin's pane unless told, and gives it a preset. */
    async start({ name, preset, pane }: StartOptions = {}) {
      const id = await succeed(['start', ...(name ? ['--name', name] : [])], pane)
      if (preset) f.automation.setPreset(id, preset)
      return id
    },
    take: (windowId: string, pane?: string | null) =>
      succeed(['terminals', 'take', f.terminalId(windowId)], pane),
    read: (windowId: string, ...rest: RunOptions) =>
      run(['terminals', 'read', f.terminalId(windowId)], ...rest),
  }
}
type Fixture = Awaited<ReturnType<typeof automationFixture>>

/** Waits for a prompt to show in the shared state, as a browser would see it. */
export async function prompted(f: Fixture, count = 1) {
  for (let i = 0; i < 400; i++) {
    const prompts = f.store.snapshot().automation.prompts
    if (prompts.length >= count) return prompts
    await sleep(10)
  }
  assert.fail('no prompt reached the browsers')
}
export const target = (f: Fixture, windowId: string) => ({
  terminalId: f.terminalId(windowId),
  connection: f.connection.name,
  window: windowId,
})
/** A terminal of another connection, whose herdr runtime automation may follow. */
export function elsewhere(f: Fixture) {
  const connection = createTestConnection(f.store, { name: 'Beta' })
  const runtime = createTestRuntime(f.store, connection)
  const terminalId = f.store.directory.register(runtime.id, 'space', 'w1:t1', 'one')
  return { connection, runtime, there: { terminalId, connection: 'Beta', window: 'one' } }
}
