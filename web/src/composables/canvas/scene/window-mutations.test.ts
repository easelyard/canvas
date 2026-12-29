import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createRuntimeWindow,
  mutateRuntimeSpace,
  mutateRuntimeWindow,
  type RuntimeMutationDeps,
} from './window-mutations.ts'

function createRecorder() {
  const writes: { path: string; method: string; body: unknown }[] = []
  const refreshed: string[] = []
  const deps: RuntimeMutationDeps = {
    async write<T = void>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) {
      writes.push({ path, method, body })
      return { terminalId: 'term-new' } as T
    },
    async refreshRuntime(runtimeId: string) {
      refreshed.push(runtimeId)
    },
  }
  return { deps, writes, refreshed }
}

test('space and window mutations refresh only the owning runtime', async () => {
  const r = createRecorder()
  await mutateRuntimeSpace(r.deps, 'rt/1', 'sp/2', 'rename', 'Work')
  await mutateRuntimeSpace(r.deps, 'rt/1', 'sp/2', 'close')
  await mutateRuntimeWindow(r.deps, 'rt-2', 'term/9', 'rename', 'Shell')
  await mutateRuntimeWindow(r.deps, 'rt-2', 'term/9', 'close')

  assert.deepEqual(r.writes, [
    { path: '/api/runtimes/rt%2F1/spaces/sp%2F2', method: 'PATCH', body: { name: 'Work' } },
    { path: '/api/runtimes/rt%2F1/spaces/sp%2F2', method: 'DELETE', body: {} },
    { path: '/api/terminals/term%2F9', method: 'PATCH', body: { name: 'Shell' } },
    { path: '/api/terminals/term%2F9', method: 'DELETE', body: {} },
  ])
  assert.deepEqual(r.refreshed, ['rt/1', 'rt/1', 'rt-2', 'rt-2'])
})

test('creating a terminal refreshes only the target runtime and reveals only while still wanted', async () => {
  const r = createRecorder()
  const revealed: string[] = []
  let pending: { terminalId: string } | undefined
  await createRuntimeWindow(
    {
      ...r.deps,
      wanted: () => true,
      markPending: (target) => {
        pending = target
      },
      isPending: (target) => pending === target,
      makeTarget: (terminalId) => ({ terminalId }),
      reveal: async (_target, terminalId) => {
        revealed.push(terminalId)
      },
    },
    { runtimeId: 'rt-fast', nativeSpaceId: 'sp-1', name: '  dev  ', referenceTerminalId: 'term-0' },
  )

  assert.deepEqual(r.writes, [
    {
      path: '/api/runtimes/rt-fast/spaces/sp-1/terminals',
      method: 'POST',
      body: { name: 'dev', referenceTerminalId: 'term-0' },
    },
  ])
  assert.deepEqual(r.refreshed, ['rt-fast'])
  assert.deepEqual(revealed, ['term-new'])

  // Retry after canvas placement failure reuses existingTerminalId without creating a duplicate window,
  // and aborts reveal when the user navigated away during refreshRuntime.
  r.writes.length = 0
  r.refreshed.length = 0
  revealed.length = 0
  let stillHere = true
  let placed = ''
  await createRuntimeWindow(
    {
      write: r.deps.write,
      refreshRuntime: async (runtimeId) => {
        r.refreshed.push(runtimeId)
        stillHere = false
      },
      placeCreated: async (terminalId) => {
        placed = terminalId
      },
      wanted: () => stillHere,
      markPending: (target) => {
        pending = target
      },
      isPending: (target) => pending === target,
      makeTarget: (terminalId) => ({ terminalId }),
      reveal: async (_target, terminalId) => {
        revealed.push(terminalId)
      },
    },
    { runtimeId: 'rt-fast', existingTerminalId: 'term-existing' },
  )
  assert.deepEqual(r.writes, [])
  assert.equal(placed, 'term-existing')
  assert.deepEqual(r.refreshed, ['rt-fast'])
  assert.deepEqual(revealed, [])
})
