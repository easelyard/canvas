// The terminals requests name: where each is now, and what people call it.
import type { AutomationLogTarget } from '../../shared/automation.ts'
import { parseId, type TerminalRef } from '../../shared/ids.ts'
import type { Runtime, RuntimeConnection } from '../model.ts'
import type { RuntimeSnapshot } from '../runtime.ts'
import { paneAddress, topology } from '../runtimes.ts'
import type { Store } from '../state.ts'
import { missing, Refused } from './refused.ts'

/** One terminal a request names: its runtime, and its pane's address there. */
export interface Resolved {
  connection: RuntimeConnection
  address: string
  /** How the log names it. */
  target: AutomationLogTarget
}

/** A terminal as a session is told of it. */
export const terminalRef = (
  runtime: RuntimeConnection,
  terminal: { id: string; name: string },
  status: RuntimeSnapshot['status'],
) => ({
  id: terminal.id,
  name: terminal.name,
  path: [runtime.connectionName, runtime.name, terminal.name].join('/'),
  ...(status !== 'online' && { offline: true }),
})

export class Targets {
  private readonly store
  private readonly snapshot

  constructor(store: Store, snapshot: (runtime: RuntimeConnection) => Promise<RuntimeSnapshot>) {
    this.store = store
    this.snapshot = snapshot
  }

  /** What a runtime lists now; it throws when the runtime cannot be read. */
  async read(runtime: RuntimeConnection) {
    return topology(this.store, runtime, await this.snapshot(runtime))
  }

  /** What a runtime lists now, or the terminals last known of one that cannot be read. */
  async listing(runtime: RuntimeConnection) {
    const snapshot = await this.snapshot(runtime).catch(() => ({
      id: runtime.id,
      runtime: runtime.runtime,
      name: runtime.name,
      status: 'offline' as const,
      readAt: 0,
      readSequence: 0,
      revision: 0,
      spaces: [],
    }))
    return topology(this.store, runtime, snapshot)
  }

  listings() {
    return Promise.all(
      this.store.list<Runtime>('runtime').map(async ({ id }) => {
        const { runtime } = this.store.requireRuntime(id)
        return { runtime, snapshot: await this.listing(runtime) }
      }),
    )
  }

  /** Only native control needs the runtime's current pane address. */
  async resolve(target: string): Promise<Resolved> {
    const id = parseId('terminal', target)
    const terminal = id && this.store.directory.find(id)
    if (!terminal) throw missing()
    const connection = this.store.requireRuntime(terminal.runtimeId).runtime
    const snapshot = await this.listing(connection)
    if (snapshot.status !== 'online') throw new Refused('automation-offline')
    const found = snapshot.spaces.flatMap((space) => space.terminals).find((t) => t.id === id)
    const names = this.names(id)
    if (!names || !found) throw missing()
    const pane = found.panes.find((item) => item.active) ?? found.panes[0]
    const address = pane && paneAddress(connection, pane)
    if (!address) throw new Refused('automation-terminal-unavailable')
    return { connection, address, target: names }
  }

  /** How the log and prompts name a terminal, while it exists. */
  names(terminalId: string): AutomationLogTarget | undefined {
    const terminal = this.store.directory.find(terminalId)
    if (!terminal) return
    const { runtime } = this.store.requireRuntime(terminal.runtimeId)
    return {
      terminalId,
      connection: [runtime.connectionName, runtime.name].join(' / '),
      window: terminal.name,
    }
  }

  /** Every terminal as a session is told of it, by reference. */
  async windowNames() {
    const terminals = new Map(
      (await this.listings()).flatMap(({ runtime, snapshot }) =>
        snapshot.spaces.flatMap((space) =>
          space.terminals.map((t) => [t.id, terminalRef(runtime, t, snapshot.status)] as const),
        ),
      ),
    )
    return ({ terminalId }: TerminalRef) => {
      const terminal = terminals.get(terminalId)
      if (!terminal) throw missing()
      return terminal
    }
  }
}
