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

test('help and version need neither an account nor a connection', () => {
  assert.equal(run(['--help']).status, 0)
  const version = run(['version'])
  assert.deepEqual([version.status, version.stdout.trim()], [0, 'development'])
})

test('unsupported commands and absent open arguments fail without starting the server', () => {
  for (const args of [['setup'], ['unknown'], ['open'], ['serve', '--unknown']]) {
    const result = run(args)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /^error: /u)
  }
})

test('open and capture outside a connected terminal say so', () => {
  for (const args of [
    ['open', '.'],
    ['capture', '/usr/bin/true'],
  ]) {
    const result = run(args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /connected terminal/u)
  }
})
