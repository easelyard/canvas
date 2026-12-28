// Which terminals each runtime holds. A terminal's ID follows one native tab for as long as that
// tab lives; every other record names the terminal by it.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { newId } from '../shared/ids.ts'
import { connectionKey, type RuntimeConnection } from './model.ts'
import { serverTime } from './server-time.ts'
import { RequestError } from './errors.ts'
import type { Store } from './state.ts'

interface Space {
  id: string
  name: string
  terminals: { id: string; nativeTabId: string; name: string }[]
}

interface TerminalEntry {
  runtimeId: string
  nativeSpaceId: string
  nativeTabId: string
  name: string
}

/** A runtime's own listing, whose terminals are native tabs. */
type NativeSpaces = readonly {
  id: string
  name: string
  terminals: readonly { id: string; name: string }[]
}[]

export class TerminalDirectory {
  private readonly store
  private readonly directories = new Map<string, Space[]>()
  private readonly terminals = new Map<string, TerminalEntry>()
  /** When the listing each runtime's directory follows was read; older ones are ignored. */
  private readonly latestRead = new Map<string, number>()

  constructor(store: Store) {
    this.store = store
    for (const { id, spaces } of store.list<{ id: string; spaces: Space[] }>('directory'))
      this.index(id, spaces)
  }

  find(id: string): TerminalEntry | undefined {
    return this.terminals.get(id)
  }

  require(id: string): TerminalEntry {
    const terminal = this.find(id)
    if (!terminal) throw new RequestError(404, 'Terminal not found')
    return terminal
  }

  idOf(runtimeId: string, nativeTabId: string): string | undefined {
    return this.spaces(runtimeId)
      .flatMap((space) => space.terminals)
      .find((terminal) => terminal.nativeTabId === nativeTabId)?.id
  }

  spaces(runtimeId: string): readonly Space[] {
    return this.directories.get(runtimeId) ?? []
  }

  /**
   * Follows a listing, unless a newer one was followed already. False when the runtime is no longer
   * reached as it was when the listing was read, which then says nothing about it.
   */
  reconcile(runtime: RuntimeConnection, listing: { readAt: number; spaces: NativeSpaces }) {
    if (!this.isCurrent(runtime)) return false
    if (listing.readAt < (this.latestRead.get(runtime.id) ?? 0)) return true
    const before = this.spaces(runtime.id)
    const known = new Map(
      before.flatMap((space) => space.terminals.map((t) => [t.nativeTabId, t.id] as const)),
    )
    const seen = new Set<string>()
    const next = listing.spaces.map((space) => ({
      id: space.id,
      name: space.name,
      terminals: space.terminals.map(({ id: nativeTabId, name }) => {
        if (seen.has(nativeTabId)) throw new RequestError(400, 'Duplicate native tab')
        seen.add(nativeTabId)
        return { id: known.get(nativeTabId) ?? this.newId(), nativeTabId, name }
      }),
    }))
    if (!isDeepStrictEqual(before, next)) this.save(runtime.id, next)
    this.latestRead.set(runtime.id, listing.readAt)
    return true
  }

  /** Records a tab the server itself created, ahead of the listing that will show it. */
  register(runtimeId: string, nativeSpaceId: string, nativeTabId: string, name: string): string {
    const existing = this.idOf(runtimeId, nativeTabId)
    if (existing) return existing
    const { runtime } = this.store.requireRuntime(runtimeId)
    const spaces = this.spaces(runtimeId).map((space) => ({
      id: space.id,
      name: space.name,
      terminals: space.terminals.map((t) => ({ id: t.nativeTabId, name: t.name })),
    }))
    let space = spaces.find((s) => s.id === nativeSpaceId)
    if (!space) spaces.push((space = { id: nativeSpaceId, name: nativeSpaceId, terminals: [] }))
    space.terminals.push({ id: nativeTabId, name })
    this.reconcile(runtime, { readAt: serverTime(), spaces })
    const id = this.idOf(runtimeId, nativeTabId)
    if (!id) throw new RequestError(404, 'Terminal not found')
    return id
  }

  /** Forgets a terminal whose tab is confirmed closed. */
  remove(id: string) {
    const terminal = this.find(id)
    if (terminal)
      this.removeNativeTabs(this.store.requireRuntime(terminal.runtimeId).runtime, [
        terminal.nativeTabId,
      ])
  }

  removeNativeTabs(runtime: RuntimeConnection, nativeTabs: readonly string[]) {
    if (!this.isCurrent(runtime)) return
    const before = this.spaces(runtime.id)
    const next = before.map((space) => ({
      ...space,
      terminals: space.terminals.filter((t) => !nativeTabs.includes(t.nativeTabId)),
    }))
    if (!isDeepStrictEqual(before, next)) this.save(runtime.id, next)
    this.latestRead.set(runtime.id, serverTime())
  }

  /** Commits an edit of these runtimes together with the end of every terminal they held. */
  retire(runtimeIds: string[], edit: () => void) {
    using transaction = this.store.begin()
    edit()
    const retired = runtimeIds.map((id) => ({ id, closed: this.write(id, []) }))
    transaction.commit()
    for (const { id, closed } of retired) {
      this.index(id, [], closed)
      this.latestRead.delete(id)
    }
  }

  /** Whether the runtime is still reached as it was when the caller read it. */
  isCurrent(runtime: RuntimeConnection) {
    const current = this.store.resolveRuntime(runtime.id)
    return !!current && connectionKey(current.runtime) === connectionKey(runtime)
  }

  private newId(): string {
    let id
    do id = newId('terminal', randomBytes(12))
    while (this.terminals.has(id))
    return id
  }

  private save(runtimeId: string, spaces: Space[]) {
    using transaction = this.store.begin()
    const closed = this.write(runtimeId, spaces)
    transaction.commit()
    this.index(runtimeId, spaces, closed)
    if (closed.size) this.store.publish()
  }

  /** Writes a directory, and forgets what every other record held for the terminals it lost. */
  private write(runtimeId: string, spaces: Space[]): Set<string> {
    const ids = (spaces: readonly Space[]) => spaces.flatMap((s) => s.terminals.map((t) => t.id))
    const closed = new Set(ids(this.spaces(runtimeId))).difference(new Set(ids(spaces)))
    if (spaces.length) this.store.upsert('directory', runtimeId, { id: runtimeId, spaces })
    else this.store.erase('directory', runtimeId)
    if (closed.size) {
      this.store.canvases.forgetWindows(closed)
      this.store.contents.removeComposers(closed)
      this.store.automation.removeWindows(runtimeId, closed)
    }
    return closed
  }

  private index(runtimeId: string, spaces: Space[], closed: ReadonlySet<string> = new Set()) {
    for (const id of closed) this.terminals.delete(id)
    this.directories.set(runtimeId, spaces)
    for (const space of spaces)
      for (const { id, nativeTabId, name } of space.terminals)
        this.terminals.set(id, { runtimeId, nativeSpaceId: space.id, nativeTabId, name })
  }
}
