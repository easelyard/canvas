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

/** `canvas internal ready` in a private HOME, as a server runs it on a connected machine. */
async function ready(home: string) {
  const { stdout } = await run(process.execPath, cliArgs(['internal', 'ready', process.execPath]), {
    env: { PATH: '/usr/bin:/bin', HOME: home },
  })
  return JSON.parse(stdout) as { node: string; payload: string; launcher: boolean }
}

async function home(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-install-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('the launcher replaces Canvas’s own earlier helper and nothing else', async (t) => {
  const root = await home(t),
    bin = join(root, '.local/bin'),
    target = join(bin, 'canvas')
  await mkdir(bin, { recursive: true })
  await writeFile(target, '#!/usr/bin/env python3\n# @thezzisu/canvas managed helper\nprint(1)\n')
  assert.deepEqual(await ready(root), {
    node: process.execPath,
    payload: cliEntry,
    launcher: true,
  })
  const launcher = await readFile(target, 'utf8')
  assert(launcher.startsWith(LAUNCHER), 'the old helper became the launcher')
  assert(launcher.includes(cliEntry))
  const other = '#!/bin/sh\necho some other canvas\n'
  await writeFile(target, other)
  await ready(root)
  assert.equal(await readFile(target, 'utf8'), other, 'a `canvas` Canvas did not write stays')
})

test('a launcher written under the package’s previous name is replaced', async (t) => {
  const root = await home(t),
    bin = join(root, '.local/bin'),
    target = join(bin, 'canvas')
  await mkdir(bin, { recursive: true })
  await writeFile(
    target,
    '#!/bin/sh\n# @thezzisu/canvas managed launcher\nexec /old/node /old/payload "$@"\n',
  )
  assert.deepEqual(await ready(root), {
    node: process.execPath,
    payload: cliEntry,
    launcher: true,
  })
  const launcher = await readFile(target, 'utf8')
  assert(launcher.startsWith(LAUNCHER), 'the old launcher became the current one')
  assert(launcher.includes(cliEntry))
})
