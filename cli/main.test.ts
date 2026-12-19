import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliArgs } from './test-cli.ts'

function run(args: string[]) {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-cli-'))
  return spawnSync(process.execPath, cliArgs(args), {
    cwd: directory.path,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: directory.path,
      CANVAS_DATA_DIR: join(directory.path, 'data'),
    },
    encoding: 'utf8',
    timeout: 10000,
  })
}

test('help and version need neither an account nor package working directory', () => {
  const help = run(['--help'])
  assert.equal(help.status, 0)
  for (const command of ['serve', 'open', 'version', 'automation', 'skills'])
    assert.ok(help.stdout.includes(command))
  assert(!help.stdout.includes('setup'))
  assert.match(help.stdout, /HERDR_SOCKET_PATH and HERDR_PANE_ID/u)
  assert.equal(run(['serve', '--help']).status, 0)
  const version = run(['version'])
  assert.equal(version.status, 0)
  assert.equal(version.stdout.trim(), 'development')
})

test('unsupported commands and absent open arguments fail without starting the server', () => {
  for (const args of [['setup'], ['unknown'], ['open'], ['serve', '--unknown']]) {
    const result = run(args)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /^error: /u)
  }
})

test('open from outside a herdr pane fails plainly without changing the caller working directory', () => {
  const result = run(['open', '.'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /connected terminal/u)
  assert(!result.stderr.includes('file not found'))
  const help = run(['open', '--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /path/u)
  assert.match(help.stdout, /HERDR_SOCKET_PATH and HERDR_PANE_ID/u)
  assert.match(help.stdout, /each invocation/u)
})

test('capture explains itself from the one bundled CLI', () => {
  const help = run(['capture', '--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--port/u)
  assert.match(help.stdout, /--origin-runtime/u)
  const missing = run(['capture', '/usr/bin/true'])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /connected terminal/u)
})
