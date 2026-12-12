// The Canvas CLI on each connected machine. The server deploys its own payload there first, over the
// connection itself, and does everything else on that machine through `canvas internal <op>`.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  commandEnvironment,
  execute,
  shellQuote,
  sshOptions,
  validateConnection,
} from './source-command.ts'
import { connectionKey, type Connection } from './state.ts'
import { connectTransport } from './connect-transport.ts'

declare const __CANVAS_BUNDLE__: boolean | undefined
/** Built as one file: the CLI is this very file. From connection, it runs the TypeScript entry. */
const bundled = typeof __CANVAS_BUNDLE__ !== 'undefined'

interface Payload {
  path: string
  hash: string
  bytes: Buffer
}
let payload: Promise<Payload> | undefined
/** The one-file CLI a remote machine runs: this bundle, or one built from connection on first use. */
export function cliPayload(): Promise<Payload> {
  return (payload ??= (async () => {
    if (bundled) {
      const path = fileURLToPath(import.meta.url),
        bytes = await readFile(path)
      return { path, bytes, hash: createHash('sha256').update(bytes).digest('hex') }
    }
    const { bundleCli } = await import('./cli-bundle.ts')
    const bytes = await bundleCli()
    const hash = createHash('sha256').update(bytes).digest('hex')
    const directory = join(tmpdir(), `canvas-cli-${process.getuid?.() ?? 'user'}`, hash),
      path = join(directory, 'canvas.mjs')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const partial = `${path}.${process.pid}.part`
    await writeFile(partial, bytes, { mode: 0o600 })
    await rename(partial, path)
    return { path, bytes, hash }
  })().catch((error) => {
    payload = undefined
    throw error
  }))
}

/** Running this server's CLI from connection on the same machine: its loader flags and entry. */
function sourceEntry() {
  const loaders: string[] = []
  for (let at = 0; at < process.execArgv.length; at++) {
    const flag = process.execArgv[at]!
    if (flag === '--import' || flag === '--require') loaders.push(flag, process.execArgv[++at]!)
    else if (/^--(?:import|require)=/u.test(flag)) loaders.push(flag)
  }
  return [...loaders, fileURLToPath(new URL('../cli/main.ts', import.meta.url))]
}

/** Where this server's CLI runs on a connection: the Node.js there, and the arguments that start it. */
export interface SourceCli {
  node: string
  /** The payload file a bridge record names, so any `canvas` there can hand off to it. */
  payload: string
  /** What follows `node` to run the CLI. */
  entry: string[]
}

/**
 * The one POSIX shell step that cannot be the CLI itself: find Node.js 24 as the user's terminal
 * does, report whether this payload is present, and receive it on stdin when asked to install.
 * The user's shell starts interactive and login, so its startup files apply (nvm, fnm, a PATH
 * line); they may print, so Node.js reports its own path after a marker. Failing that, PATH.
 */
export const BOOTSTRAP = String.raw`set -u
hash=$1
node=$(CANVAS_RESOLVING_ENVIRONMENT=1 "${'$'}{SHELL:-/bin/sh}" -i -l -c "node -p \"'canvas-node:'+process.execPath\"" </dev/null 2>/dev/null | sed -n 's/^canvas-node://p' | tail -n 1)
case $node in /*) ;; *) node=$(command -v node 2>/dev/null) || node= ;; esac
if [ -z "$node" ] || ! "$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' 2>/dev/null; then
  echo 'Canvas needs Node.js 24 or newer as node in your shell' >&2
  exit 3
fi
root=$HOME/.local/share/canvas/cli
if [ -f "$root/$hash/canvas.mjs" ]; then printf 'present\n%s\n%s\n' "$node" "$root/$hash/canvas.mjs"; exit 0; fi
if [ "${'$'}{2:-}" != install ]; then printf 'missing\n%s\n' "$node"; exit 0; fi
umask 077
mkdir -p "$root" || exit 1
incoming=$(mktemp -d "$root/.incoming.XXXXXX") || exit 1
if ! cat > "$incoming/canvas.mjs"; then rm -rf "$incoming"; exit 1; fi
exec "$node" "$incoming/canvas.mjs" internal install "$hash" "$node"`

function sshShell(connection: Connection, script: string, args: string[]) {
  return [
    ...sshOptions(connection),
    `exec /bin/sh -c ${shellQuote(script)} canvas-bootstrap ${args.map(shellQuote).join(' ')}`,
  ]
}

function streamTo(connection: Connection, args: string[], input: Buffer) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('ssh', sshShell(connection, BOOTSTRAP, args), {
      env: commandEnvironment(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '',
      stderr = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), 120_000)
    timer.unref()
    child.stdout.on('data', (chunk: Buffer) => (stdout = (stdout + chunk).slice(-64 * 1024)))
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk).slice(-1200)))
    child.stdin.on('error', () => {})
    child.once('error', reject)
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(stderr.trim() || 'Canvas CLI could not be installed'))
    })
    child.stdin.end(input)
  })
}

const absolute = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && !/[\x00-\x1f\x7f]/u.test(value)

async function deploy(connection: Connection): Promise<SourceCli> {
  const { hash, bytes } = await cliPayload()
  // Startup files may print first; the bootstrap's own lines come last.
  const lines = (
    await execute({ file: 'ssh', args: sshShell(connection, BOOTSTRAP, [hash]) })
  ).split('\n')
  const at =
    lines.lastIndexOf('present') >= 0 ? lines.lastIndexOf('present') : lines.lastIndexOf('missing')
  const [state, node, path] = at < 0 ? [] : lines.slice(at)
  if (!absolute(node) || (state === 'present' && !absolute(path)))
    throw new Error('Invalid Canvas CLI bootstrap response')
  if (state === 'present') return { node, payload: path!, entry: [path!] }
  // Startup files may print first here too; the installer's reply is the last line.
  const reply = (await streamTo(connection, [hash, 'install'], bytes)).split('\n').at(-1) ?? ''
  let installed: { node?: unknown; payload?: unknown }
  try {
    installed = JSON.parse(reply) as typeof installed
  } catch {
    throw new Error('Invalid Canvas CLI installation response')
  }
  if (
    installed.node !== node ||
    typeof installed.payload !== 'string' ||
    !installed.payload.startsWith('/')
  )
    throw new Error('Invalid Canvas CLI installation response')
  return { node, payload: installed.payload, entry: [installed.payload] }
}

const deployed = new Map<string, Promise<SourceCli>>()

/** This server's CLI on a connection, deployed once per connection identity. */
export function connectionCli(connection: Connection): Promise<SourceCli> {
  validateConnection(connection)
  const key = connectionKey(connection)
  let cli = deployed.get(key)
  if (!cli) {
    cli =
      connection.transport === 'connect'
        ? cliPayload().then(async ({ hash, bytes }) => {
            const { stdout, stderr, code } = await connectTransport.execute(
              connection.id,
              'install',
              [hash, process.execPath],
              { input: bytes },
            )
            if (code !== 0)
              throw new Error(stderr.toString().trim() || 'Canvas CLI could not be installed')
            const installed = JSON.parse(stdout.toString()) as { node?: unknown; payload?: unknown }
            if (
              typeof installed.node !== 'string' ||
              !installed.node.startsWith('/') ||
              typeof installed.payload !== 'string' ||
              !installed.payload.startsWith('/')
            )
              throw new Error('Invalid Canvas CLI installation response')
            return { node: installed.node, payload: installed.payload, entry: [installed.payload] }
          })
        : connection.transport === 'local'
          ? bundled
            ? cliPayload().then(({ path }) => ({
                node: process.execPath,
                payload: path,
                entry: [path],
              }))
            : Promise.resolve({
                node: process.execPath,
                // Plain Node.js starts this, as a hand-off does; it loads the TypeScript itself.
                payload: fileURLToPath(new URL('../cli/connection.mjs', import.meta.url)),
                entry: sourceEntry(),
              })
          : deploy(connection)
    deployed.set(key, cli)
    cli.catch(() => {
      if (deployed.get(key) === cli) deployed.delete(key)
    })
  }
  return cli
}

/** Forgets a connection's deployment, so its next operation looks again. */
export function forgetConnectionCli(connection: Connection) {
  deployed.delete(connectionKey(connection))
}

/** One `canvas internal` operation as a command to spawn; only SSH adds one quoted shell line. */
export function remoteCommand(
  connection: Connection,
  cli: SourceCli,
  operation: string,
  args: string[],
) {
  const command = [cli.node, ...cli.entry, 'internal', operation, ...args]
  return connection.transport === 'local'
    ? { file: command[0]!, args: command.slice(1), env: commandEnvironment() }
    : {
        file: 'ssh',
        args: [...sshOptions(connection), `exec ${command.map(shellQuote).join(' ')}`],
        env: commandEnvironment(),
      }
}

/** One `canvas internal` operation on a connection, as a command to spawn. */
export async function connectionOperation(
  connection: Connection,
  operation: string,
  args: string[],
) {
  if (connection.transport === 'connect') throw new Error('Use connectOperation for Connect')
  return remoteCommand(connection, await connectionCli(connection), operation, args)
}

export function connectOperation(
  connection: Connection,
  operation: string,
  args: string[],
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
) {
  if (connection.transport !== 'connect') throw new Error('Connection does not use Connect')
  return connectTransport.spawnOperation(connection.id, operation, args, options)
}

/** Runs one operation to completion and returns its stdout; its stderr becomes the error. */
export async function runOperation(
  connection: Connection,
  operation: string,
  args: string[] = [],
  options: { input?: string | Buffer; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<string> {
  if (connection.transport === 'connect') {
    const child = connectOperation(connection, operation, args, options)
    const stdout = [] as Buffer[]
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk).slice(-1200)))
    if (options.input === undefined) child.stdin?.end()
    else if (typeof options.input === 'string' || Buffer.isBuffer(options.input))
      child.stdin?.end(options.input)
    else for await (const chunk of options.input) child.stdin?.write(chunk)
    const code = await child.exited
    if (code !== 0)
      throw new Error(stderr.trim() || `Canvas operation ${operation} failed`)
    return Buffer.concat(stdout).toString().trimEnd()
  }
  const command = await connectionOperation(connection, operation, args)
  return await new Promise((resolve, reject) => {
    const child: ChildProcessWithoutNullStreams = spawn(command.file, command.args, {
      env: command.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.signal ? { signal: options.signal } : {}),
    })
    let stdout = '',
      stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 15_000)
    timer.unref()
    child.stdout.on('data', (chunk: Buffer) => (stdout = (stdout + chunk).slice(-4 * 1024 * 1024)))
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk).slice(-1200)))
    child.stdin.on('error', () => {})
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(options.signal?.aborted ? options.signal.reason : error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout.trimEnd())
      else {
        // Its Node.js or payload may be gone (removed by another server, or by hand): any failure
        // makes the next operation look again, which costs one SSH round trip.
        if (connection.transport === 'ssh') forgetConnectionCli(connection)
        reject(new Error(stderr.trim() || `Canvas operation ${operation} failed`))
      }
    })
    child.stdin.end(options.input ?? '')
  })
}

/** Points the connection's `canvas` launcher at this server's CLI; bridges then name it. */
export async function readyConnectionCli(connection: Connection): Promise<SourceCli> {
  const cli = await connectionCli(connection)
  if (connection.transport === 'ssh' || bundled) await runOperation(connection, 'ready', [cli.node])
  return cli
}
