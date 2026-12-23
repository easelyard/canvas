import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const sourceRoot = dirname(import.meta.dirname)
const run = promisify(execFile)

/** Runs `body` in a server process of its own, with the environment and flags given. */
async function server(body: string, env: Record<string, string> = {}) {
  const script = `import { log, announceLogging, watchEventLoop } from './server/log.ts';\n${body}`
  return run(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: sourceRoot,
    env: { PATH: process.env.PATH || '/usr/bin:/bin', ...env },
  })
}
const lines = (stderr: string) =>
  stderr
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)

test('detail is written only for the categories NODE_DEBUG names', async () => {
  const body = `announceLogging();
log('link', 'socket', { state: 'open' });
log('connection', 'probe', { state: 'ok' });`
  const off = await server(body)
  assert.equal(off.stderr, '')
  const link = await server(body, { NODE_DEBUG: 'canvas:link' })
  assert.match(link.stderr, /^Canvas diagnostics: canvas:link\n/u)
  assert.deepEqual(
    lines(link.stderr).map(({ e, state }) => [e, state]),
    [['socket', 'open']],
  )
  const all = await server(body, { NODE_DEBUG: 'canvas:*' })
  assert.match(all.stderr, /^Canvas diagnostics: canvas:link, canvas:connection\n/u)
  assert.deepEqual(
    lines(all.stderr).map((line) => line.e),
    ['socket', 'probe'],
  )
  // A misspelt category turns nothing on, and no diagnostics line says otherwise.
  assert.equal((await server(body, { NODE_DEBUG: 'canvas:lnk' })).stderr, '')
})

test('an event loop held for a quarter second or more is a warning', async () => {
  const { stdout } =
    await server(`process.on('warning', (w) => console.log(w.code + ' ' + JSON.parse(w.message).ms));
const watch = watchEventLoop();
await new Promise((resolve) => setTimeout(resolve, 150));
const end = performance.now() + 400;
while (performance.now() < end);
await new Promise((resolve) => setTimeout(resolve, 150));
watch[Symbol.dispose]();`)
  const [code, ms] = stdout.trim().split(' ')
  assert.equal(code, 'CANVAS_EVENT_LOOP')
  assert(Number(ms) >= 250, stdout)
})
