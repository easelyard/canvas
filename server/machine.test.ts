import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { readConfig } from '../cli/config.ts'
import { ConnectService } from './connect.ts'
import { Machines } from './machine.ts'
import type { Connection } from './model.ts'
import { Store } from './state.ts'
import { testConnectionId } from './test-ids.ts'

test('SSH prepares only its own machine and leaves a replacement foreground alone', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'canvas-ssh-'))
  const previous = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    SHELL: process.env.SHELL,
  }
  const store = new Store(':memory:')
  const connect = new ConnectService()
  const errors: string[] = []
  const machines = new Machines({
    store,
    connect,
    host: '127.0.0.1',
    port: 3010,
    log: (_, fields) => errors.push(String(fields?.error)),
  })
  t.after(async () => {
    machines.close()
    connect.close()
    store.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  // Run only the bootstrap shell locally. Replace the SSH forward with a marker.
  const started = join(home, 'started')
  await writeFile(
    join(home, 'ssh'),
    `#!/bin/sh
for arg do
  if [ "$arg" = -R ]; then echo ready >> "$HOME/started"; exit 0; fi
done
exec /bin/sh -c "$arg"
`,
    { mode: 0o700 },
  )
  Object.assign(process.env, {
    HOME: home,
    PATH: home + ':' + previous.PATH,
    SHELL: '/bin/false',
    XDG_CONFIG_HOME: join(home, '.config'),
  })
  const connection: Connection = {
    id: testConnectionId(),
    name: 'Owner',
    transport: 'ssh',
    target: 'fixture',
  }
  store.put('connection', connection)
  const directory = join(home, '.local/state/canvas')
  const socket = join(directory, 'connect.sock')
  await mkdir(directory, { recursive: true })
  const launched = async (n: number) =>
    t.waitFor(
      async () => {
        assert.equal(await readFile(started, 'utf8'), 'ready\n'.repeat(n), errors.join('\n'))
      },
      { timeout: 20_000 },
    )
  machines.ensure(connection)
  await launched(1)
  let online = true
  t.mock.method(connect, 'online', (id: string) => online && id === connection.id)
  const config = await readConfig()
  assert.equal(config?.connectionId, connection.id)
  assert.deepEqual(config?.endpoint, { unix: socket })
  await writeFile(socket, 'in use')
  const other = { ...connection, id: testConnectionId() }
  machines.ensure(other)
  await t.waitFor(() => assert.match(errors.join('\n'), /already connected to Owner/u), {
    timeout: 10_000,
  })
  machines.stop(other.id)
  assert.equal(await readFile(socket, 'utf8'), 'in use')
  assert.equal((await readConfig())?.connectionId, connection.id)
  await sleep(1200)
  assert.equal(await readFile(started, 'utf8'), 'ready\n')
  assert.deepEqual(await readConfig(), config)
  online = false
  await launched(2)
  machines.close()
})
