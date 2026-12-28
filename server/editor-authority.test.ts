import assert from 'node:assert/strict'
import { afterEach, test, type TestContext } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { commandEnvironment, editorAuthority } from './connection-command.ts'
import type { Connection } from './model.ts'

const connection: Connection = { id: 'fixture', name: 'Fixture', transport: 'ssh' }

const environment = process.env
afterEach(() => void (process.env = environment))

/** An `ssh` that keeps the arguments it was given and prints `output` as its configuration. */
async function fakeSsh(t: TestContext, output: string) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-editor-authority-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'output'), output)
  await writeFile(
    join(root, 'ssh'),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${root}/arguments'\ncat '${root}/output'\n`,
    { mode: 0o700 },
  )
  process.env = { ...environment, PATH: `${root}:${environment.PATH}` }
  return async () => (await readFile(join(root, 'arguments'), 'utf8')).trimEnd().split('\n')
}

test("an SSH target resolves through the connection's own options and exposes only its address", async (t) => {
  const given = await fakeSsh(
    t,
    'hostname host.example\nuser alice\nport 2201\nidentityfile /fixture/secret-key\nproxycommand fixture-token',
  )
  assert.deepEqual(
    await editorAuthority({
      ...connection,
      target: 'ssh://alice@host.example:2201',
      sshIdentityFile: '/fixture/private key',
      sshKnownHostsFile: '/fixture/known hosts',
    }),
    { hostName: 'host.example', user: 'alice', port: 2201 },
  )
  const args = await given()
  assert.equal(args[0], '-G')
  assert.equal(args[args.indexOf('-p') + 1], '2201')
  assert(args.includes('/fixture/private key'))
  assert(args.includes('UserKnownHostsFile="/fixture/known hosts"'))
  assert.deepEqual(args.slice(-2), ['--', 'alice@host.example'])
})

test('an IPv6 address loses its brackets, and an alias takes what the SSH configuration says', async (t) => {
  for (const [target, output, expected] of [
    [
      'ssh://dev@[2001:db8::20]:2222',
      'hostname [2001:db8::20]\nuser dev\nport 2222',
      { hostName: '2001:db8::20', user: 'dev', port: 2222 },
    ],
    [
      'workstation-alias',
      'host workstation-alias\nhostname workstation.example\nuser remote-user\nport 2022',
      { hostName: 'workstation.example', user: 'remote-user', port: 2022 },
    ],
  ] as const) {
    await fakeSsh(t, output)
    assert.deepEqual(await editorAuthority({ ...connection, target }), expected)
  }
})

test('a missing or invalid SSH address field is refused', async (t) => {
  for (const output of [
    'hostname host\nuser dev',
    'hostname host\nuser dev\nport 70000',
    'hostname host\nport 22',
  ]) {
    await fakeSsh(t, output)
    await assert.rejects(
      editorAuthority({ ...connection, target: 'bad-alias' }),
      /could not be resolved/u,
    )
  }
})

test('a local connection names the Canvas machine, never a loopback or wildcard listener', async () => {
  for (const [listener, publicHost, publicPort, hostName] of [
    ['192.0.2.40', undefined, undefined, '192.0.2.40'],
    ['127.0.0.1', undefined, undefined, hostname()],
    ['::', undefined, undefined, hostname()],
    ['127.0.0.1, 192.0.2.40', undefined, undefined, '192.0.2.40'],
    ['192.0.2.40', 'public.example', '2022', 'public.example'],
  ] as const) {
    process.env = {
      ...environment,
      CANVAS_HOST: listener,
      CANVAS_PUBLIC_SSH_HOST: publicHost,
      CANVAS_PUBLIC_SSH_PORT: publicPort,
    }
    assert.deepEqual(await editorAuthority({ ...connection, transport: 'local' }), {
      hostName,
      user: userInfo().username,
      port: Number(publicPort ?? 22),
    })
  }
})

test('a command inherits where its configuration lies, and nothing unnamed', () => {
  process.env = { APPDATA: 'N:\\Roaming', XDG_CONFIG_HOME: '/config', FIXTURE_TOKEN: 'secret' }
  assert.deepEqual(commandEnvironment(), {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    XDG_CONFIG_HOME: '/config',
    APPDATA: 'N:\\Roaming',
  })
})
