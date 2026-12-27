import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { machineIdentity } from './terminal.ts'

async function listen(t: TestContext, path: string) {
  await mkdir(dirname(path), { recursive: true })
  const server = createServer().listen(path)
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
}

test('outside any pane, a command names a runtime this machine runs', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'canvas-identity-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  const env = { HOME: home, XDG_RUNTIME_DIR: join(home, 'run') }
  assert.equal(await machineIdentity({}, env), undefined)

  const core = join(home, 'run/herdr-core/default.sock')
  await listen(t, core)
  const running = { runtime: 'hc', nativeSocket: core, pane: '' }
  assert.deepEqual(await machineIdentity({}, env), running)
  assert.equal(await machineIdentity({ originRuntime: 'herdr' }, env), undefined)

  const herdr = join(home, '.config/herdr/herdr.sock')
  await listen(t, herdr)
  await listen(t, join(home, '.config/herdr/herdr-client.sock'))
  assert.deepEqual(await machineIdentity({}, env), {
    runtime: 'herdr',
    nativeSocket: herdr,
    pane: '',
  })
  assert.deepEqual(await machineIdentity({ originRuntime: 'hc' }, env), running)
})
