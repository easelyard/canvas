import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { PREVIEW_IDLE_MS, type MachineRequest } from '../../shared/connect.ts'
import { runOperation } from './machine.ts'

/** Asks this machine for an operation, as its foreground connection does. */
async function ask(request: MachineRequest) {
  let value: unknown
  const send = (frame: string) => (value = JSON.parse(frame).value)
  const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket
  await runOperation(socket, { type: 'run', id: 'run', request })
  return value
}

test('a machine serves as many previews as it is asked for, until each is stopped', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-previews-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'page.html'), 'page')
  const start = { operation: 'preview-start', file: join(root, 'page.html') } as const
  // One after another: each start sees those before it.
  for (let count = 0; count < 40; count++) {
    const { id } = (await ask(start)) as { id: string }
    t.after(async () =>
      assert.deepEqual(await ask({ operation: 'preview-stop', id }), { stopped: true }),
    )
  }
})

test('a preview nobody requests anything of ends, though Canvas never stopped it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-preview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'page.html'), 'page')
  const { setTimeout } = globalThis
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms: number, ...args: []) =>
    setTimeout(run, ms >= PREVIEW_IDLE_MS ? 1000 : ms, ...args),
  )
  const { id, port, path } = (await ask({
    operation: 'preview-start',
    file: join(root, 'page.html'),
  })) as { id: string; port: number; path: string }
  t.after(() => ask({ operation: 'preview-stop', id }))
  const served = () =>
    fetch(`http://127.0.0.1:${port}${path}`).then(
      (response) => response.ok,
      () => false,
    )
  for (let count = 0; count < 15; count++) {
    assert(await served(), 'each request keeps it')
    await sleep(100)
  }
  await sleep(1500)
  assert(!(await served()))
  assert.deepEqual(await ask({ operation: 'preview-stop', id }), { stopped: false })
})
