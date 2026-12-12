// Test helpers: the CLI as a terminal runs it, from connection.
import { fileURLToPath } from 'node:url'

/** The CLI entry a test spawns; bridge records name it so no command hands off elsewhere. */
export const cliEntry = fileURLToPath(new URL('./main.ts', import.meta.url))
export const cliLoader = fileURLToPath(
  new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url),
)

/** Node.js arguments that run `canvas <args>` from connection. */
export const cliArgs = (args: string[]) => ['--import', cliLoader, cliEntry, ...args]

/** What a connection's deployed CLI is, for services that record it in bridges. */
export const testCli = async () => ({ node: process.execPath, payload: cliEntry })

/** Where a test fails the CLI's bridge discovery: the registry, a record, its probe or the connection. */
export type BridgeFault = { stage: 'registry' | 'record' | 'probe' | 'connect'; errno: number }

/**
 * A preload for one CLI run, as the Python helper's tests patched its module: shorter open
 * timeouts (in seconds), a terminal on stderr, or an errno at one stage of bridge discovery.
 */
export function cliHooks(options: {
  registry: string
  timeouts?: { start: number; idle: number }
  tty?: boolean
  fault?: BridgeFault
}) {
  const { registry, timeouts, tty, fault } = options
  return `import { createRequire, syncBuiltinESMExports } from 'node:module'
import { constants } from 'node:os'
import { dirname } from 'node:path'
const require = createRequire(import.meta.url)
${
  timeouts
    ? `const { openTimeouts } = await import(${JSON.stringify(new URL('./open.ts', import.meta.url).href)})
openTimeouts.start = openTimeouts.reference = ${timeouts.start * 1000}
openTimeouts.idle = ${timeouts.idle * 1000}`
    : ''
}
${tty ? "Object.defineProperty(process.stderr, 'isTTY', { value: true })" : ''}
${
  fault
    ? `const failure = () => Object.assign(new Error('private failure detail'), {
  code: Object.keys(constants.errno).find((name) => constants.errno[name] === ${fault.errno}),
  errno: -${fault.errno},
})
const stage = ${JSON.stringify(fault.stage)}, registry = ${JSON.stringify(registry)}
const fs = require('node:fs/promises'), net = require('node:net')
const { lstat, open } = fs, { createConnection } = net
fs.lstat = (path, ...rest) => stage === 'registry' && path === registry ? Promise.reject(failure()) : lstat(path, ...rest)
fs.open = (path, ...rest) => stage === 'record' && dirname(String(path)) === registry ? Promise.reject(failure()) : open(path, ...rest)
let connections = 0
net.createConnection = (...args) => {
  if (++connections !== (stage === 'probe' ? 1 : stage === 'connect' ? 2 : 0)) return createConnection(...args)
  const socket = new net.Socket()
  process.nextTick(() => socket.emit('error', failure()))
  return socket
}
syncBuiltinESMExports()`
    : ''
}
`
}
