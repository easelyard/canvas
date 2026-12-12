// The machine behind each Connection: keeping its `canvas connect` running and asking it to work.
//
// Local and SSH differ only in how `canvas connect` is started there; every request and stream
// afterwards goes through the connection's foreground socket, exactly as Connect does.
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'
import { readConfig, saveConfig } from '../cli/config.ts'
import { ready } from '../cli/internal/install.ts'
import type { ConnectService } from './connect.ts'
import { connectionKey, type Connection, type RuntimeConnection, type Store } from './state.ts'
import { cliPayload } from './cli-payload.ts'
import { commandEnvironment, shellQuote, sshOptions, validateConnection } from './source-command.ts'

declare const __CANVAS_BUNDLE__: boolean | undefined

/** Running this server's CLI from source on the same machine: its loader flags and entry. */
function sourceEntry() {
  const loaders: string[] = []
  for (let at = 0; at < process.execArgv.length; at++) {
    const flag = process.execArgv[at]!
    if (flag === '--import' || flag === '--require') loaders.push(flag, process.execArgv[++at]!)
    else if (/^--(?:import|require)=/u.test(flag)) loaders.push(flag)
  }
  return [...loaders, fileURLToPath(new URL('../cli/main.ts', import.meta.url))]
}

/**
 * The one POSIX shell step no `canvas` command can take: find Node.js 24 as the user's terminal
 * does, deploy the CLI payload by hash, and start `canvas connect`. Startup files may print, so
 * Node.js reports itself after a marker.
 */
const BOOTSTRAP = String.raw`set -u
hash=$1
action=${'$'}{2:-state}
node=$(CANVAS_RESOLVING_ENVIRONMENT=1 "${'$'}{SHELL:-/bin/sh}" -i -l -c "node -p \"'canvas-node:'+process.execPath\"" </dev/null 2>/dev/null | sed -n 's/^canvas-node://p' | tail -n 1)
case $node in /*) ;; *) node=$(command -v node 2>/dev/null) || node= ;; esac
if [ -z "$node" ] || ! "$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' 2>/dev/null; then
  echo 'Canvas needs Node.js 24 or newer as node in your shell' >&2
  exit 3
fi
root=$HOME/.local/share/canvas/cli
payload=$root/$hash/canvas.mjs
sock=$HOME/.local/state/canvas/connect.sock
if [ "$action" = install ]; then
  umask 077
  mkdir -p "$root" "$HOME/.local/state/canvas" || exit 1
  incoming=$(mktemp -d "$root/.incoming.XXXXXX") || exit 1
  if ! cat > "$incoming/canvas.mjs"; then rm -rf "$incoming"; exit 1; fi
  "$node" "$incoming/canvas.mjs" internal install "$hash" "$node" >/dev/null || exit 1
  rm -f "$sock"
  printf 'present\n%s\n%s\n%s\n' "$node" "$payload" "$sock"
  exit 0
fi
if [ ! -f "$payload" ]; then printf 'missing\n%s\n' "$node"; exit 0; fi
if [ "$action" = state ]; then
  mkdir -p "$HOME/.local/state/canvas" || exit 1
  rm -f "$sock"
  printf 'present\n%s\n%s\n%s\n' "$node" "$payload" "$sock"
  exit 0
fi
"$node" "$payload" internal configure || exit 1
exec "$node" "$payload" connect`

/** The Connection a machine request is for: a joined runtime names its owner, never itself. */
const ownerId = (connection: Connection | RuntimeConnection) =>
  'connectionId' in connection ? connection.connectionId : connection.id

interface Launcher {
  key: string
  stop: () => void
}

export interface MachineOptions {
  store: Store
  connect: ConnectService
  /** The address a machine on this host reaches the server at. */
  host: string
  port: number
  log: (event: string, fields?: Record<string, unknown>) => void
}

export class Machines {
  private readonly launchers = new Map<string, Launcher>()

  constructor(private readonly options: MachineOptions) {}

  request(
    connection: Connection | RuntimeConnection,
    request: MachineRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    return this.options.connect.request(ownerId(connection), request, options)
  }

  stream(
    connection: Connection | RuntimeConnection,
    request: StreamRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    return this.options.connect.openStream(ownerId(connection), request, options)
  }

  /** A launcher runs for every local or SSH connection; Connect machines run their own. */
  sync() {
    const present = new Set<string>()
    for (const connection of this.options.store.list<Connection>('connection')) {
      present.add(connection.id)
      this.ensure(connection)
    }
    for (const id of this.launchers.keys()) if (!present.has(id)) this.stop(id)
  }

  ensure(connection: Connection) {
    const key = connectionKey(connection)
    const current = this.launchers.get(connection.id)
    if (current?.key === key) return
    current?.stop()
    this.launchers.delete(connection.id)
    if (connection.transport === 'connect') return
    const launcher: Launcher = { key, stop: () => {} }
    let stopped = false
    launcher.stop = () => {
      stopped = true
      launcher.stop = () => {}
    }
    this.launchers.set(connection.id, launcher)
    void this.keep(connection, () => stopped).catch((error) =>
      this.options.log('launcher', { connection: connection.id, error: (error as Error).message }),
    )
  }

  stop(connectionId: string) {
    this.launchers.get(connectionId)?.stop()
    this.launchers.delete(connectionId)
  }

  close() {
    for (const launcher of this.launchers.values()) launcher.stop()
    this.launchers.clear()
  }

  /** Starts the launcher, and starts it again whenever it ends, until this launcher is replaced. */
  private async keep(connection: Connection, stopped: () => boolean) {
    let delay = 1_000
    while (!stopped()) {
      try {
        await this.launch(connection, stopped)
      } catch (error) {
        this.options.log('launcher', { connection: connection.id, error: (error as Error).message })
      }
      if (stopped()) return
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, 30_000)
    }
  }

  private async launch(connection: Connection, stopped: () => boolean) {
    validateConnection(connection)
    const token = this.options.store.issueConnectionToken(connection.id)
    if (connection.transport === 'local') {
      const endpoint = {
        url: `http://${this.options.host}:${this.options.port}`,
      }
      const existing = await readConfig().catch(() => undefined)
      if (existing && existing.connectionId !== connection.id)
        throw new Error(
          `This machine is already connected to ${existing.name}; only one Canvas instance may use it`,
        )
      await saveConfig({
        endpoint,
        token,
        connectionId: connection.id,
        name: connection.name,
      })
      // The machine's own shell finds the same build the server runs: the managed launcher.
      const payload = await cliPayload()
      await ready(process.execPath, payload.path)
      const bundled = typeof __CANVAS_BUNDLE__ !== 'undefined'
      const args = bundled
        ? [fileURLToPath(import.meta.url), 'connect']
        : sourceEntry().concat('connect')
      const child = spawn(process.execPath, args, {
        env: commandEnvironment(),
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      await this.ended(child, stopped)
      return
    }
    const { node, payload, socket } = await this.deploy(connection)
    const config = JSON.stringify({
      endpoint: { unix: socket },
      token,
      connectionId: connection.id,
      name: connection.name,
    })
    const child = this.ssh(connection, [BOOTSTRAP, payloadHash(payload), 'connect'], {
      forward: `${socket}:${this.options.host}:${this.options.port}`,
      stdin: config + '\n',
    })
    this.options.log('launcher', { connection: connection.id, node, state: 'connected' })
    await this.ended(child, stopped)
  }

  /** The CLI and the connect socket on an SSH machine; deploys the payload when it is missing. */
  private async deploy(connection: Connection) {
    const { hash, bytes } = await cliPayload()
    let state = await this.bootstrap(connection, [BOOTSTRAP, hash, 'state'])
    if (state[0] === 'missing') {
      state = await this.bootstrap(connection, [BOOTSTRAP, hash, 'install'], bytes)
    }
    const [where, node, payload, socket] = state
    if (
      where !== 'present' ||
      !node?.startsWith('/') ||
      !payload?.startsWith('/') ||
      !socket?.startsWith('/')
    )
      throw new Error('Invalid Canvas CLI bootstrap response')
    return { node, payload, socket }
  }

  private async bootstrap(connection: Connection, args: string[], input?: Buffer) {
    const child = this.ssh(connection, args, { input })
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > 64 * 1024) child.kill()
      chunks.push(chunk)
    }
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    if (code !== 0) {
      const stderr =
        (await child.stderrText()).trim().split('\n').pop() || 'Canvas CLI setup failed'
      throw new Error(stderr)
    }
    // Startup files may print first; the bootstrap's own lines come last.
    const lines = Buffer.concat(chunks).toString().split('\n')
    const at = Math.max(lines.lastIndexOf('present'), lines.lastIndexOf('missing'))
    if (at < 0) throw new Error('Invalid Canvas CLI bootstrap response')
    return lines.slice(at).filter(Boolean)
  }

  private ssh(
    connection: Connection,
    args: string[],
    options: { input?: Buffer; stdin?: string; forward?: string } = {},
  ) {
    const ssh = sshOptions(connection, options.forward ? ['-R', options.forward] : [])
    const command = [
      ...ssh,
      `exec /bin/sh -c ${shellQuote(args[0]!)} canvas-bootstrap ${args.slice(1).map(shellQuote).join(' ')}`,
    ]
    const child = spawn('ssh', command, {
      env: commandEnvironment(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stderr: Buffer[] = []
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.reduce((total, part) => total + part.length, 0) < 8192) stderr.push(chunk)
    })
    child.stdin.on('error', () => {})
    if (options.input) child.stdin.end(options.input)
    else if (options.stdin !== undefined) child.stdin.end(options.stdin)
    else child.stdin.end()
    ;(child as ChildProcess & { stderrText(): Promise<string> }).stderrText = async () =>
      Buffer.concat(stderr).toString()
    return child as ChildProcess & { stderrText(): Promise<string> }
  }

  private ended(child: ChildProcess, stopped: () => boolean) {
    return new Promise<void>((resolve) => {
      child.once('error', () => resolve())
      child.once('close', () => resolve())
      const timer = setInterval(() => {
        if (stopped()) child.kill('SIGTERM')
      }, 250)
      timer.unref()
      child.once('close', () => clearInterval(timer))
    })
  }
}

const payloadHash = (path: string) => path.split('/').at(-2)!

let active: Machines | undefined
export function setMachines(machines: Machines | undefined) {
  active = machines
}
/** The one machine layer of this server, as the runtime adapters ask it. */
export function machines(): Machines {
  if (!active) throw new Error('Machine access is not ready')
  return active
}
