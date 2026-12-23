import { randomUUID } from 'node:crypto'
import type { PaneAction } from '../../shared/pane-context.ts'
import { coreDisplay } from './display.ts'
import {
  closePane,
  closeTab,
  coreWindowMetadata,
  label,
  layoutChanged,
  localTerminal,
  nodeAt,
  object,
  panes,
  parseDocument,
  spaceIn,
  splitNode,
  tabIn,
  tabNode,
  terminalsOf,
  text,
  validId,
  type CoreDocument,
  type CoreNode,
  type CoreSnapshot,
  type CoreSpace,
  type CoreTab,
  type CoreTerminal,
} from './document.ts'
import { CoreRpcError } from './rpc.ts'

export interface CoreApi {
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
}

/** A failed call's kind, as CoreRpcError carries it. */
const rpcKind = (error: unknown) =>
  object(error) && typeof error.kind === 'string' ? error.kind : undefined
function conflict(error: unknown): boolean {
  return rpcKind(error) === 'conflict'
}

export class CoreLayout {
  readonly rpc

  constructor(rpc: CoreApi) {
    this.rpc = rpc
  }

  private async document(): Promise<{ value: CoreDocument; version: number }> {
    const response = await this.rpc.call('doc.get', { name: 'herdr-app' })
    if (!Number.isSafeInteger(response.version) || Number(response.version) < 0)
      throw new Error('Invalid core document version')
    return { value: parseDocument(response.value), version: Number(response.version) }
  }

  async snapshot(terminalSnapshot?: readonly Record<string, unknown>[]): Promise<CoreSnapshot> {
    const [status, list, document] = await Promise.all([
      this.rpc.call('server.status', {}),
      terminalSnapshot
        ? Promise.resolve({ terminals: terminalSnapshot })
        : this.rpc.call('terminal.list', { all: true }),
      this.document(),
    ])
    if (!object(status.core) || !validId(status.core.id) || !Array.isArray(list.terminals))
      throw new Error('Invalid herdr-core snapshot')
    const terminals = list.terminals
      .filter(object)
      .filter((value) => typeof value.address === 'string' && !value.address.includes('/'))
      .map((value) => {
        if (!validId(value.address) || typeof value.state !== 'string' || !object(value.labels))
          throw new Error('Invalid core terminal record')
        return {
          ...value,
          turn:
            Number.isSafeInteger(value.turn) && Number(value.turn) >= 0 ? Number(value.turn) : 0,
          labels: Object.fromEntries(
            Object.entries(value.labels).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          ),
        } as CoreTerminal
      })
    return {
      coreId: status.core.id,
      document: document.value,
      documentVersion: document.version,
      terminals,
    }
  }

  list(snapshot: CoreSnapshot) {
    return snapshot.document.spaces.map((space) => ({
      id: space.id,
      name: space.name || this.spaceName(snapshot, space),
      terminals: space.tabs
        .map((tab) => coreWindowMetadata(snapshot, tab.id)!)
        .map((window) => ({
          id: window.id,
          name: window.name,
          status: window.status,
          panes: window.panes,
        })),
    }))
  }

  private spaceName(snapshot: CoreSnapshot, space: CoreSpace): string {
    const address = space.tabs.flatMap(terminalsOf)[0]
    const terminal = snapshot.terminals.find((item) => item.address === address)
    const folder = terminal?.foreground?.cwd || terminal?.cwd || space.folder
    return folder.split(/[\\/]/u).filter(Boolean).at(-1) || space.id
  }

  findWindow(snapshot: CoreSnapshot, spaceId: string, tabId: string): CoreTab {
    const tab = spaceIn(snapshot.document, spaceId).tabs.find((tab) => tab.id === tabId)
    if (!tab) throw new Error('Window no longer belongs to this space; refresh the overview')
    return tab
  }

  private async write(
    update: (doc: CoreDocument) => void | boolean,
    authorized = () => true,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.document()
      const changed = update(current.value)
      if (!authorized()) throw new Error('Core operation was cancelled')
      if (changed === false) return
      try {
        await this.rpc.call('doc.set', {
          name: 'herdr-app',
          value: current.value,
          version: current.version,
        })
        return
      } catch (error) {
        if (!conflict(error) || attempt === 2) throw error
      }
    }
  }

  /** A final native exit removes its pane from the shared app document, not its
   * retained terminal record. Identity checks make delayed/duplicate events safe. */
  async reconcileClosedPanes(
    expected: readonly { id: string; terminal: string }[],
    authorized = () => true,
  ): Promise<void> {
    if (!expected.length) return
    try {
      await this.write((doc) => {
        let removed = false
        for (const space of doc.spaces)
          for (const tab of space.tabs)
            for (const target of expected) {
              const node = nodeAt(tab.root, target.id)
              if (!node || localTerminal(node.content?.terminal) !== target.terminal) continue
              if (closePane(doc, space, tab, node.id)) removed = true
            }
        return removed
      }, authorized)
    } catch (error) {
      // A lost acknowledgement is not a failed write. Confirm only the target
      // identities, without retrying the mutation or touching native records.
      try {
        const current = await this.document()
        const remaining = current.value.spaces.flatMap((space) =>
          space.tabs.flatMap((tab) => panes(tab)),
        )
        if (
          expected.every(
            (target) =>
              !remaining.some((pane) => pane.id === target.id && pane.terminal === target.terminal),
          )
        )
          return
      } catch {
        /* Preserve the original error if the outcome is still unknown. */
      }
      throw error
    }
  }

  /**
   * The folder a new terminal starts in, as herdr-app resolves one: the terminal the person came
   * from, else the space's first live terminal; then the space's own folder. The shared document
   * carries no focus, so a tab's first terminal stands in for its focused one.
   */
  private folderFor(
    snapshot: CoreSnapshot,
    space: CoreSpace,
    referenceWindowId?: string,
  ): { cwd?: string; terminal?: CoreTerminal } {
    const reference = referenceWindowId
      ? space.tabs.find((tab) => tab.id === referenceWindowId)
      : undefined
    const tabs = reference
      ? [reference, ...space.tabs.filter((tab) => tab !== reference)]
      : space.tabs
    for (const tab of tabs)
      for (const pane of panes(tab)) {
        const terminal = snapshot.terminals.find((item) => item.address === pane.terminal)
        if (!terminal || terminal.state !== 'live') continue
        return {
          cwd: terminal.foreground?.cwd || terminal.cwd || space.folder || undefined,
          terminal,
        }
      }
    return { cwd: space.folder || undefined }
  }

  private async start(
    cwd?: string,
    size?: { cols: number; rows: number },
  ): Promise<{ address: string; cwd?: string }> {
    const run = (folder?: string) =>
      this.rpc.call('terminal.run', {
        argv: [],
        ...(folder ? { cwd: folder } : {}),
        ...(size && size.cols > 0 && size.rows > 0
          ? { size: { cols: size.cols, rows: size.rows } }
          : {}),
        display: coreDisplay(),
        keep: true,
        no_parent: true,
        wait: false,
        labels: { 'herdr.seen': '0' },
      })
    let result: Record<string, unknown>
    try {
      result = await run(cwd)
    } catch (error) {
      // An implicit folder can be gone (a removed worktree, a moved project). The app retries
      // once where the core itself starts; Canvas records the folder that actually worked.
      if (!cwd || !(error instanceof CoreRpcError) || error.kind !== 'spawn_failed') throw error
      result = await run(undefined)
    }
    const address = result.address
    if (!validId(address)) throw new Error('Core did not return the created terminal address')
    return { address, cwd: typeof result.cwd === 'string' && result.cwd ? result.cwd : undefined }
  }

  private async born(address: string, spaceId: string, tabId: string): Promise<void> {
    // The committed document is authoritative. These discovery hints are redundant;
    // losing their acknowledgement must not make the UI repeat a successful create.
    try {
      await this.rpc.call('terminal.label', {
        terminal: address,
        labels: { 'herdr.space': spaceId, 'herdr.tab': tabId },
      })
    } catch {
      /* the next document snapshot still identifies the created terminal */
    }
  }

  private async discard(address: string, error: unknown): Promise<never> {
    // A failed reply does not prove a failed write. Never stop a terminal whose
    // successful layout save (or another client's adoption) we can still observe.
    let document: CoreDocument
    try {
      document = (await this.document()).value
    } catch {
      throw new Error(
        `Layout save outcome is unknown; terminal ${address} is preserved. Reconnect and inspect Terminals before retrying.`,
      )
    }
    if (
      document.spaces.some((space) => space.tabs.some((tab) => terminalsOf(tab).includes(address)))
    )
      throw new Error(
        `Layout save outcome is uncertain; terminal ${address} is preserved in the shared layout. Refresh before retrying.`,
      )
    // Only the freshly created and confirmed unreferenced terminal is eligible.
    try {
      await this.rpc.call('terminal.kill', { terminal: address })
    } catch {
      throw new Error(
        `Layout could not be saved; terminal ${address} remains running and is listed in Terminals. ${error instanceof Error ? error.message : 'Try again after refreshing.'}`,
      )
    }
    throw error
  }

  private async committed(tabId: string, address: string): Promise<boolean> {
    try {
      return (await this.document()).value.spaces.some((space) =>
        space.tabs.some((tab) => tab.id === tabId && terminalsOf(tab).includes(address)),
      )
    } catch {
      return false
    }
  }

  /** Writes the layout that shows a terminal just started, or ends that terminal. */
  private async place(
    address: string,
    spaceId: string,
    tabId: string,
    update: (doc: CoreDocument) => void,
    authorized?: () => boolean,
  ): Promise<void> {
    try {
      await this.write(update, authorized)
    } catch (error) {
      if (!(await this.committed(tabId, address))) await this.discard(address, error)
    }
    await this.born(address, spaceId, tabId)
  }

  async createSpace(
    name = '',
    sourceSpaceId?: string,
    referenceWindowId?: string,
  ): Promise<{ spaceId: string; windowId: string }> {
    name = label(name)
    const snapshot = await this.snapshot()
    const source = sourceSpaceId ? spaceIn(snapshot.document, sourceSpaceId) : undefined
    const folder = source ? this.folderFor(snapshot, source, referenceWindowId) : {}
    const spaceId = `s-${randomUUID()}`,
      windowId = `t-${randomUUID()}`
    const { address, cwd = folder.cwd || '' } = await this.start(folder.cwd)
    await this.place(address, spaceId, windowId, (doc) => {
      doc.spaces.push({ id: spaceId, name, folder: cwd, tabs: [tabNode(windowId, '', address)] })
    })
    return { spaceId, windowId }
  }

  async createWindow(
    spaceId: string,
    name = '',
    referenceWindowId?: string,
  ): Promise<{ spaceId: string; windowId: string }> {
    name = label(name)
    const snapshot = await this.snapshot()
    const { cwd, terminal } = this.folderFor(
      snapshot,
      spaceIn(snapshot.document, spaceId),
      referenceWindowId,
    )
    const windowId = `t-${randomUUID()}`
    const { address } = await this.start(cwd, terminal)
    await this.place(address, spaceId, windowId, (doc) => {
      spaceIn(doc, spaceId).tabs.push(tabNode(windowId, name, address))
    })
    return { spaceId, windowId }
  }

  async renameSpace(spaceId: string, name: string): Promise<void> {
    await this.write((doc) => {
      spaceIn(doc, spaceId).name = label(name)
    })
  }

  async renameWindow(spaceId: string, tabId: string, name: string): Promise<void> {
    this.findWindow(await this.snapshot(), spaceId, tabId)
    await this.write((doc) => {
      tabIn(spaceIn(doc, spaceId), tabId).name = label(name)
    })
  }

  private async endRemoved(addresses: string[]): Promise<void> {
    const latest = await this.snapshot()
    const retained = new Set(
      latest.document.spaces.flatMap((space) => space.tabs.flatMap(terminalsOf)),
    )
    const failures: string[] = []
    for (const address of new Set(addresses)) {
      if (
        retained.has(address) ||
        !latest.terminals.some((item) => item.address === address && item.state === 'live')
      )
        continue
      try {
        await this.rpc.call('terminal.kill', { terminal: address })
      } catch {
        // An exit racing our kill is still a confirmed close. A lost reply alone is not.
        try {
          const record = await this.rpc.call('terminal.get', { terminal: address })
          if (record.state === 'live') failures.push(address)
        } catch (error) {
          if (rpcKind(error) !== 'not_found') failures.push(address)
        }
      }
    }
    if (failures.length)
      throw new Error(
        `Layout was closed, but these terminals could not be stopped and remain in Terminals: ${failures.join(', ')}`,
      )
  }

  async closeSpace(spaceId: string): Promise<string[]> {
    const space = spaceIn((await this.snapshot()).document, spaceId)
    await this.write((doc) => {
      const current = spaceIn(doc, spaceId)
      if (JSON.stringify(current.tabs) !== JSON.stringify(space.tabs)) throw layoutChanged()
      doc.spaces = doc.spaces.filter((item) => item !== current)
    })
    await this.endRemoved(space.tabs.flatMap(terminalsOf))
    return space.tabs.map((tab) => tab.id)
  }

  async closeWindow(spaceId: string, tabId: string): Promise<void> {
    const tab = this.findWindow(await this.snapshot(), spaceId, tabId)
    await this.write((doc) => {
      const space = spaceIn(doc, spaceId),
        current = tabIn(space, tabId)
      if (JSON.stringify(current) !== JSON.stringify(tab)) throw layoutChanged()
      closeTab(doc, space, current)
    })
    await this.endRemoved(terminalsOf(tab))
  }

  async paneAction(
    spaceId: string,
    tabId: string,
    paneId: string,
    action: Exclude<PaneAction, { action: 'zoom' } | { action: 'focus' }>,
    authorized = () => true,
  ): Promise<CoreSnapshot> {
    const snapshot = await this.snapshot()
    const tab = this.findWindow(snapshot, spaceId, tabId)
    const pane = panes(tab).find((pane) => pane.id === paneId)
    if (!pane) throw layoutChanged()
    if (!authorized()) throw new Error('Core operation was cancelled')
    const source = snapshot.terminals.find((item) => item.address === pane.terminal)
    const address =
      action.action === 'split-right' || action.action === 'split-down'
        ? (
            await this.start(
              source?.foreground?.cwd ||
                source?.cwd ||
                spaceIn(snapshot.document, spaceId).folder ||
                undefined,
              source,
            )
          ).address
        : undefined
    const update = (doc: CoreDocument) => {
      const space = spaceIn(doc, spaceId),
        current = tabIn(space, tabId),
        node = nodeAt(current.root, paneId)
      if (!node || text(node.content?.terminal) !== (pane.terminal || '')) throw layoutChanged()
      if (action.action === 'rename') node.title = label(action.name)
      else if (action.action === 'close') {
        if (!closePane(doc, space, current, node.id)) throw layoutChanged()
      } else splitNode(node, action.action === 'split-right' ? 'row' : 'column', address!)
    }
    if (address) await this.place(address, spaceId, tabId, update, authorized)
    else await this.write(update, authorized)
    if (action.action === 'close' && pane.terminal) await this.endRemoved([pane.terminal])
    return this.snapshot()
  }

  async markSeen(address: string, turn: number): Promise<void> {
    await this.rpc.call('terminal.label', {
      terminal: address,
      labels: { 'herdr.seen': String(turn) },
    })
  }

  async setSplitRatio(
    spaceId: string,
    tabId: string,
    path: boolean[],
    ratio: number,
    authorized = () => true,
  ): Promise<CoreSnapshot> {
    if (
      !Number.isFinite(ratio) ||
      ratio < 0.1 ||
      ratio > 0.9 ||
      !Array.isArray(path) ||
      !path.length ||
      path.length > 512 ||
      path.some((item) => typeof item !== 'boolean')
    )
      throw new Error('Invalid Herdr split ratio')
    const tab = this.findWindow(await this.snapshot(), spaceId, tabId)
    const indices: number[] = []
    let index = 0
    for (const item of path) {
      if (item) index++
      else {
        indices.push(index)
        index = 0
      }
    }
    if (path.at(-1) !== false) throw new Error('Invalid Herdr split path')
    const locate = (root: CoreNode): { node: CoreNode; boundary: number } => {
      let node = root
      for (const at of indices.slice(0, -1)) {
        const child = node.children?.[at]
        if (!child) throw layoutChanged()
        node = child
      }
      const boundary = indices.at(-1)!
      if (
        !['row', 'column'].includes(node.type) ||
        !node.children?.[boundary] ||
        boundary >= node.children.length - 1
      )
        throw layoutChanged()
      return { node, boundary }
    }
    const signature = (node: CoreNode) =>
      JSON.stringify([
        node.id,
        node.type,
        node.children!.map((child) => [child.id, child.hidden || false]),
      ])
    const expected = signature(locate(tab.root).node)
    await this.write((doc) => {
      const current = locate(tabIn(spaceIn(doc, spaceId), tabId).root)
      if (signature(current.node) !== expected) throw layoutChanged()
      const shown = current.node
        .children!.map((child, at) => ({
          child,
          at,
          weight: Math.max(0.01, Number(child.size?.weight) || 1),
        }))
        .filter((item) => !item.child.hidden)
      const before = shown.filter((item) => item.at <= current.boundary),
        after = shown.filter((item) => item.at > current.boundary)
      if (!before.length || !after.length) throw layoutChanged()
      const left = before.reduce((sum, item) => sum + item.weight, 0),
        right = after.reduce((sum, item) => sum + item.weight, 0)
      for (const item of before) item.child.size = { weight: (item.weight / left) * ratio }
      for (const item of after) item.child.size = { weight: (item.weight / right) * (1 - ratio) }
    }, authorized)
    return this.snapshot()
  }
}
