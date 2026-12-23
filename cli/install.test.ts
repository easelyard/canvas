import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { cliArgs, cliEntry } from './test-cli.ts'

const run = promisify(execFile)
const LAUNCHER = '#!/bin/sh\n# @easelyard/canvas managed launcher\n'

test('ready updates its managed launcher and leaves other files alone', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'canvas-install-')),
    bin = join(home, '.local/bin'),
    target = join(bin, 'canvas')
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(bin, { recursive: true })
  /** `canvas internal ready`, as a server runs it on a connected machine. */
  const ready = async () => {
    const args = cliArgs(['internal', 'ready', process.execPath])
    const { stdout } = await run(process.execPath, args, {
      env: { PATH: '/usr/bin:/bin', HOME: home },
    })
    return JSON.parse(stdout)
  }
  await writeFile(target, LAUNCHER + 'exec /old/node /old/payload "$@"\n')
  assert.deepEqual(await ready(), { node: process.execPath, payload: cliEntry, launcher: true })
  const launcher = await readFile(target, 'utf8')
  assert(launcher.startsWith(LAUNCHER) && launcher.includes(cliEntry))
  const other = '#!/bin/sh\necho some other canvas\n'
  await writeFile(target, other)
  assert.equal((await ready()).launcher, false)
  assert.equal(await readFile(target, 'utf8'), other)
})
