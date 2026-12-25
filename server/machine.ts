// The machine behind each Connection: keeping its `canvas connect` running and asking it to work.
//
// Local and SSH differ only in how `canvas connect` is started there; every request and stream
// afterwards goes through the connection's foreground socket, exactly as Connect does.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'
import { saveConfig } from '../cli/config.ts'
import { ready } from '../cli/internal/install.ts'
import type { ConnectService } from './connect.ts'
import { connectionIdOf, connectionKey, type Connection, type RuntimeConnection } from './model.ts'
import type { Store } from './state.ts'
import { cliPayload } from './cli-payload.ts'
import {
  commandEnvironment,
  shellQuote,
  sshOptions,
  validateConnection,
} from './connection-command.ts'

// Login files can print first. Only accept a marked path from a compatible Node.
const BOOTSTRAP = String.raw`set -u
hash=$1
action=$2
probe='const [major, minor, patch] = process.versions.node.split(/[.-]/).map(Number)
if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) process.exit(1)
console.log("canvas-node:" + process.execPath)'
node=$(CANVAS_RESOLVING_ENVIRONMENT=1 CANVAS_NODE_PROBE="$probe" "${'$'}{SHELL:-/bin/sh}" -i -l -c '
  node -e "$CANVAS_NODE_PROBE" || "$(nvm which 26)" -e "$CANVAS_NODE_PROBE"
' </dev/null 2>/dev/null | sed -n 's/^canvas-node://p' | tail -n 1)
case $node in
  /*) ;;
  *) node=$(node -e "$probe" 2>/dev/null | sed -n 's/^canvas-node://p') ;;
esac
if [ -z "$node" ]; then
  echo 'Canvas requires Node.js 26.15.1 or newer. Install it in your shell or with nvm install 26.' >&2
  exit 3
fi
root=$HOME/.local/share/canvas/cli
payload=$root/$hash/canvas.mjs
if [ "$action" = connect ]; then exec "$node" "$payload" connect; fi
sock=$HOME/.local/state/canvas/connect.sock
umask 077
if [ "$action" = install ]; then
  # Only the first line is configuration. The remaining bytes are the missing CLI.
  IFS= read -r config || exit 1
  mkdir -p "$root" || exit 1
  incoming=$(mktemp -d "$root/.incoming.XXXXXX") || exit 1
  trap 'rm -rf "$incoming"' EXIT
  cat > "$incoming/canvas.mjs" || exit 1
  printf '%s\n' "$config" | "$node" "$incoming/canvas.mjs" internal configure "$sock" "$hash" || exit 1
elif [ -f "$payload" ]; then
  "$node" "$payload" internal configure "$sock" || exit 1
else
  printf 'missing\n'
  exit 0
fi
# Only the owner may clear a stale forward.
mkdir -p "$HOME/.local/state/canvas" || exit 1
rm -f "$sock" || exit 1
printf 'present\n%s\n' "$sock"`

const run = promisify(execFile)

/** How long to wait before launching again, doubled with each launch that did not hold. */
const RELAUNCH_MS = 1_000
const MAX_RELAUNCH_MS = 30_000

interface Launcher {
  key: string
  controller: AbortController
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

  private readonly options

  constructor(options: MachineOptions) {
    this.options = options
  }

  request(
    connection: Connection | RuntimeConnection,
    request: MachineRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    return this.options.connect.request(connectionIdOf(connection), request, options)
  }

  stream(
    connection: Connection | RuntimeConnection,
    request: StreamRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    return this.options.connect.openStream(connectionIdOf(connection), request, options)
  }

  /** A launcher runs for every local or SSH connection; Connect machines run their own. */
  sync() {
    const present = new Set<string>()
    for (const connection of this.options.store.list<Connection>('connection')) {
      present.add(connection.id)
      this.ensure(connection)
    }
    for (const id of [...this.launchers.keys(), ...this.options.connect.connected()])
      if (!present.has(id)) {
        this.stop(id)
        this.options.connect.disconnect(id)
      }
  }

  ensure(connection: Connection) {
    if (!this.options.store.allowedTransports.includes(connection.transport)) return
    const key = connectionKey(connection)
    const current = this.launchers.get(connection.id)
    if (current?.key === key) return
    this.stop(connection.id)
    if (connection.transport === 'connect') return
    const controller = new AbortController()
    this.launchers.set(connection.id, { key, controller })
    void this.keep(connection, controller.signal)
  }

  stop(connectionId: string) {
    this.launchers.get(connectionId)?.controller.abort()
    this.launchers.delete(connectionId)
  }

  close() {
    for (const id of this.launchers.keys()) this.stop(id)
  }

  /** A replacement foreground can outlive our child. Leave it and its token alone. */
  private async keep(connection: Connection, signal: AbortSignal) {
    let delay = RELAUNCH_MS
    while (!signal.aborted) {
      const began = performance.now()
      try {
        if (!this.options.connect.online(connection.id)) await this.launch(connection, signal)
      } catch (error) {
        if (signal.aborted) return
        this.options.log('launcher', { connection: connection.id, error: (error as Error).message })
      }
      if (performance.now() - began > MAX_RELAUNCH_MS) delay = RELAUNCH_MS
      await sleep(delay, undefined, { signal }).catch(() => {})
      delay = Math.min(delay * 2, MAX_RELAUNCH_MS)
    }
  }

  private async launch(connection: Connection, signal: AbortSignal) {
    validateConnection(connection)
    const { path, hash, bytes } = await cliPayload()
    signal.throwIfAborted()
    if (this.options.connect.online(connection.id)) return
    const config = {
      connectionId: connection.id,
      name: connection.name,
      token: this.options.store.access.issueConnectionToken(connection.id),
    }
    const env = commandEnvironment()
    const address = `${this.options.host}:${this.options.port}`
    if (connection.transport === 'local') {
      await saveConfig({ ...config, endpoint: { url: `http://${address}` } })
      await ready(process.execPath, path)
      signal.throwIfAborted()
      const child = spawn(process.execPath, [path, 'connect'], {
        env,
        signal,
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      await once(child, 'close')
      return
    }

    const remote = (action: string, extra?: string[]) => [
      ...sshOptions(connection, extra),
      `exec /bin/sh -c ${shellQuote(BOOTSTRAP)} canvas-bootstrap ${shellQuote(hash)} ${action}`,
    ]
    const prepare = async (action: 'state' | 'install') => {
      const setup = run('ssh', remote(action), { env, signal, maxBuffer: 64 * 1024 })
      const stdin = setup.child.stdin!
      stdin.on('error', () => {})
      stdin.write(JSON.stringify(config) + '\n')
      stdin.end(action === 'install' ? bytes : undefined)
      try {
        const { stdout } = await setup
        // Ignore any login banners before the bootstrap answer.
        return stdout.trimEnd().split('\n').slice(-2)
      } catch (error) {
        const reason = (error as { stderr?: string }).stderr?.trim().split('\n').pop()
        throw new Error(reason || 'Canvas CLI setup failed')
      }
    }
    let state = await prepare('state')
    if (state.at(-1) === 'missing') state = await prepare('install')
    const [where, socket] = state
    if (where !== 'present' || !socket?.startsWith('/'))
      throw new Error('Invalid Canvas CLI bootstrap response')
    signal.throwIfAborted()
    const args = remote('connect', ['-o', 'ExitOnForwardFailure=yes', '-R', `${socket}:${address}`])
    const child = spawn('ssh', args, { env, signal, stdio: 'ignore' })
    await once(child, 'close')
  }
}

let active: Machines | undefined
export function setMachines(machines: Machines | undefined) {
  active = machines
}
/** The one machine layer of this server, as the runtime adapters ask it. */
export function machines(): Machines {
  if (!active) throw new Error('Machine access is not ready')
  return active
}
