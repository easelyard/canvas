// The herdr runtime: its sockets, resources, operations and windows.
import { ensureSocketTunnel } from '../ssh-tunnels.ts'
import type { Duplex } from 'node:stream'
import { connectTransport } from '../connect-transport.ts'
import type { RuntimeConnection } from '../state.ts'
import { createHerdrClient } from '../herdr/client.ts'
import { PaneTitles, paneTitle, type PaneRecord } from '../herdr/pane-titles.ts'
import { watchHerdr } from './watch.ts'
import { followRuntime, type StartWatch } from '../source-follow.ts'
import {
  HerdrApiError,
  herdrApiRequest,
  localHerdrSockets,
  parseHerdrSockets,
  validateHerdrLocation,
  type HerdrSockets,
} from '../herdr/api.ts'
import { aggregateStatus, herdrStatus } from '../../shared/status.ts'
import { validateConnection } from '../source-command.ts'
import { runOperation } from '../source-cli.ts'
import {
  closeTerminals,
  forgetEndpoint,
  holding,
  onRelease,
  rememberEndpoint,
  trackTerminal,
  tunnelRequest,
} from '../source-connections.ts'
import {
  DEFAULT_WAIT_SECONDS,
  type PaneResource,
  type Runtime,
  type RuntimeListing,
  type TerminalControl,
  type WaitOutcome,
} from '../runtimes.ts'

async function discoverHerdrSockets(
  connection: RuntimeConnection,
  signal?: AbortSignal,
): Promise<HerdrSockets> {
  signal?.throwIfAborted()
  validateHerdrLocation(connection)
  if (connection.transport === 'local') return localHerdrSockets(connection)
  const location = { herdrSocket: connection.herdrSocket, herdrSession: connection.herdrSession }
  return parseHerdrSockets(
    await runOperation(connection, 'herdr-sockets', [JSON.stringify(location)], { signal }),
  )
}

async function connectedHerdrSockets(
  connection: RuntimeConnection,
  signal?: AbortSignal,
): Promise<{ api: string | Duplex; client: string | Duplex }> {
  const paths = await rememberEndpoint(connection, () => discoverHerdrSockets(connection, signal))
  signal?.throwIfAborted()
  if (connection.transport === 'connect') {
    const [api, client] = await Promise.all([
      connectTransport.openSocket(connection.connectionId, paths.api),
      connectTransport.openSocket(connection.connectionId, paths.client),
    ])
    return { api, client }
  }
  if (connection.transport === 'local') return paths
  const tunnel = await ensureSocketTunnel({
    ...tunnelRequest(connection, { 'herdr.sock': paths.api, 'herdr-client.sock': paths.client }),
    signal,
  })
  return { api: tunnel.sockets['herdr.sock']!, client: tunnel.sockets['herdr-client.sock']! }
}

/** Pane titles of each followed herdr connection, as its watch is told them. */
const followedTitles = new Map<string, PaneTitles>()
onRelease((connectionId) => {
  for (const [id, titles] of followedTitles)
    if (connectionId === undefined || id === connectionId) {
      followedTitles.delete(id)
      titles.clear()
    }
})
function titlesOf(connection: RuntimeConnection): PaneTitles {
  let titles = followedTitles.get(connection.id)
  if (!titles) followedTitles.set(connection.id, (titles = new PaneTitles()))
  return titles
}

const watch: StartWatch<RuntimeListing> = async (connection, handlers, signal) => {
  validateConnection(connection)
  const titles = titlesOf(connection)
  try {
    const { api } = await connectedHerdrSockets(connection, signal)
    const watching = watchHerdr(api, {
      snapshot: (result, read) => handlers.snapshot(listing(connection, result), read),
      pane: (record) => titles.update(record),
      ended(error) {
        // What it said may be out of date, and it may listen elsewhere when it is back.
        titles.clear()
        forgetEndpoint(connection)
        handlers.ended(error)
      },
    })
    return {
      refresh: () => watching.refresh(),
      close() {
        watching.close()
        titles.clear()
      },
    }
  } catch (error) {
    forgetEndpoint(connection)
    throw error
  }
}

async function requestHerdr(
  connection: RuntimeConnection,
  method: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
  timeoutMs?: number,
  /** Input's last check, as the request is issued. */
  ready?: () => void,
) {
  validateConnection(connection)
  return holding(connection, async () => {
    try {
      const { api } = await connectedHerdrSockets(connection, signal)
      ready?.()
      return await herdrApiRequest(api, method, params, { signal, timeoutMs })
    } catch (error) {
      // Only a server that was not reached may listen elsewhere now.
      if (!(error instanceof HerdrApiError) && !signal?.aborted) forgetEndpoint(connection)
      throw error
    }
  })
}

function name(value: string): string {
  if (!value.trim() || value.length > 100 || /[\x00-\x1f\x7f]/u.test(value))
    throw new Error('Name must contain 1–100 characters without control characters')
  return value.trim()
}

async function resources(
  connection: RuntimeConnection,
  signal?: AbortSignal,
): Promise<RuntimeListing> {
  return listing(connection, await requestHerdr(connection, 'session.snapshot', {}, signal))
}

/** What Canvas lists of a `session.snapshot`. */
function listing(connection: RuntimeConnection, response: Record<string, unknown>): RuntimeListing {
  const snapshot = response.snapshot as {
    version?: unknown
    agents: Array<{ pane_id: string; state_change_seq: number }>
    workspaces: Array<{ workspace_id: string; label: string }>
    tabs: Array<{ workspace_id: string; tab_id: string; label: string; agent_status?: string }>
    layouts: Array<{ tab_id: string; focused_pane_id: string }>
    panes: Array<{
      tab_id: string
      pane_id: string
      label?: string
      display_agent?: string
      agent?: string
      agent_status?: string
      terminal_title_stripped?: string
    }>
  }
  if (
    !snapshot ||
    !['workspaces', 'tabs', 'layouts', 'panes', 'agents'].every((key) =>
      Array.isArray(snapshot[key as keyof typeof snapshot]),
    ) ||
    snapshot.agents.some(
      (agent) => !Number.isSafeInteger(agent?.state_change_seq) || agent.state_change_seq < 0,
    )
  )
    throw new Error('Unexpected herdr snapshot response')
  // A followed connection's titles may be newer than this snapshot: per pane, the newer wins.
  const titles = followedTitles.get(connection.id)
  titles?.replace(snapshot.panes as PaneRecord[])
  // PaneInfo.focused is global; layouts retain each tab's selected pane.
  const focusedPanes = new Map(
    snapshot.layouts.map((layout) => [layout.tab_id, layout.focused_pane_id]),
  )
  const sequences = new Map(snapshot.agents.map((agent) => [agent.pane_id, agent.state_change_seq]))
  const spaces = snapshot.workspaces.map((workspace) => ({
    id: workspace.workspace_id,
    name: workspace.label || workspace.workspace_id,
    windows: snapshot.tabs
      .filter((tab) => tab.workspace_id === workspace.workspace_id)
      .map((tab) => {
        const panes: PaneResource[] = snapshot.panes
          .filter((pane) => pane.tab_id === tab.tab_id)
          .map((pane, index) => ({
            id: pane.pane_id,
            name: pane.label || pane.display_agent || pane.agent || String(index + 1),
            active: focusedPanes.get(tab.tab_id) === pane.pane_id,
            terminalTitle: titles?.title(pane.pane_id) ?? paneTitle(pane.terminal_title_stripped),
            ...(pane.display_agent || pane.agent
              ? { agent: pane.display_agent || pane.agent }
              : {}),
            status: herdrStatus(pane.agent_status),
            ...(sequences.has(pane.pane_id) ? { stateSequence: sequences.get(pane.pane_id) } : {}),
          }))
        return {
          id: tab.tab_id,
          name: tab.label || tab.tab_id,
          status: panes.length
            ? aggregateStatus(panes.map((pane) => pane.status))
            : herdrStatus(tab.agent_status),
          panes,
        }
      }),
  }))
  // This is the connected server's build identity, already included in its resource snapshot.
  const version = typeof snapshot.version === 'string' ? snapshot.version.trim() : ''
  const serverVersion =
    version && version.length <= 128 && !/[\x00-\x1f\x7f-\x9f]/u.test(version) ? version : undefined
  return { spaces, ...(serverVersion ? { serverVersion } : {}) }
}

/** A draft probe owns its temporary forward and never joins an existing connection. */

function createdWindow(response: Record<string, unknown>): { spaceId: string; windowId: string } {
  const tab = response.tab as { workspace_id?: unknown; tab_id?: unknown } | undefined
  if (
    typeof tab?.workspace_id !== 'string' ||
    !tab.workspace_id ||
    typeof tab.tab_id !== 'string' ||
    !tab.tab_id
  )
    throw new Error('Unexpected herdr creation response')
  return { spaceId: tab.workspace_id, windowId: tab.tab_id }
}

async function requireSpace(connection: RuntimeConnection, spaceId: string, windowId?: string) {
  const { spaces } = await resources(connection)
  const space = spaces.find((space) => space.id === spaceId)
  if (!space) throw new Error('Space no longer exists; refresh the overview')
  if (windowId && !space.windows.some((window) => window.id === windowId))
    throw new Error('Window no longer belongs to this space; refresh the overview')
  return space
}

const STATUS_POLL_MS = 500
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, ms)
    function done() {
      signal.removeEventListener('abort', done)
      clearTimeout(timer)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
/** A pane's agent status, or undefined once herdr no longer has the pane. */
async function paneStatus(connection: RuntimeConnection, pane: string, signal?: AbortSignal) {
  try {
    const result = await requestHerdr(connection, 'pane.get', { pane_id: pane }, signal)
    return String((result.pane as { agent_status?: unknown }).agent_status ?? 'unknown')
  } catch (error) {
    if (error instanceof HerdrApiError && /not found/u.test(error.message)) return
    throw error
  }
}
/** Core's wait, as far as herdr can tell: its agent status, checked twice a second. */
async function waitForStatus(
  connection: RuntimeConnection,
  pane: string,
  seconds: number,
  signal: AbortSignal,
): Promise<WaitOutcome> {
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    const status = await paneStatus(connection, pane, signal)
    if (status === undefined) return { ended: true, reason: 'exit', status: null }
    // As in Core, a program that never reported a status is working until it exits.
    if (status !== 'working' && status !== 'unknown')
      return { ended: true, reason: 'status', status }
    if (Date.now() >= deadline)
      return { ended: false, reason: 'timeout', status: status === 'unknown' ? null : status }
    await sleep(Math.min(STATUS_POLL_MS, deadline - Date.now()), signal)
  }
}
/** herdr reports a wait that ran out as an error; Core as a check-in. */
const timedOut = (error: unknown) =>
  error instanceof HerdrApiError && /timed out/u.test(error.message)

/**
 * Core's terminal control on herdr's pane API. herdr is weaker: a send types the text and Enter at
 * once, without waiting for quiet or for a person's draft, and reports no turn, so a wait does not
 * follow a send; a wait for output also matches output printed before it began.
 */
const control: TerminalControl = {
  async read(connection, pane, lines, signal) {
    const result = await requestHerdr(
      connection,
      'pane.read',
      {
        pane_id: pane,
        connection: 'recent',
        format: 'text',
        ...(lines !== undefined ? { lines } : {}),
      },
      signal,
    )
    const read = result.read as { text?: unknown; truncated?: unknown }
    return { text: String(read.text ?? ''), complete: read.truncated !== true }
  },
  async send(connection, pane, text, { wait, timeout }, { signal, ready }) {
    await requestHerdr(
      connection,
      'pane.send_input',
      { pane_id: pane, text, keys: ['enter'] },
      signal,
      undefined,
      ready,
    )
    return wait
      ? { wait: await waitForStatus(connection, pane, timeout ?? DEFAULT_WAIT_SECONDS, signal) }
      : {}
  },
  async keys(connection, pane, keys, { input: { signal, ready } }) {
    await requestHerdr(
      connection,
      'pane.send_keys',
      { pane_id: pane, keys },
      signal,
      undefined,
      ready,
    )
  },
  async wait(connection, pane, { timeout, output }, signal) {
    const seconds = timeout ?? DEFAULT_WAIT_SECONDS
    if (output === undefined) return waitForStatus(connection, pane, seconds, signal)
    try {
      await requestHerdr(
        connection,
        'pane.wait_for_output',
        {
          pane_id: pane,
          connection: 'recent',
          match: { type: 'substring', value: output },
          timeout_ms: seconds * 1000,
        },
        signal,
        seconds * 1000 + 15_000,
      )
      return { ended: true, reason: 'output' }
    } catch (error) {
      if (timedOut(error)) return { ended: false, reason: 'timeout' }
      throw error
    }
  },
  // Core's stop key: Escape for a program that reports its status, else Ctrl+C.
  async interrupt(connection, pane, { input: { signal, ready } }) {
    const status = await paneStatus(connection, pane, signal)
    const key = status && status !== 'unknown' ? 'esc' : 'ctrl+c'
    await requestHerdr(
      connection,
      'pane.send_keys',
      { pane_id: pane, keys: [key] },
      signal,
      undefined,
      ready,
    )
    return { key, outcome: 'unknown' }
  },
}

/** herdr, through its API socket and its native client endpoint. */
export const herdrRuntime: Runtime = {
  control,
  async version(connection, signal) {
    const { serverVersion } = await resources(connection, signal)
    if (!serverVersion) throw new Error('Herdr did not report a server version')
    return serverVersion
  },
  resources: (connection) => resources(connection),
  nativeSocket: async (connection) =>
    (await rememberEndpoint(connection, () => discoverHerdrSockets(connection))).api,
  watch,
  async createSpace(connection, label, sourceSpaceId) {
    if (sourceSpaceId) await requireSpace(connection, sourceSpaceId)
    return createdWindow(
      await requestHerdr(connection, 'workspace.create', {
        ...(label?.trim() ? { label: name(label) } : {}),
        ...(sourceSpaceId ? { source_workspace_id: sourceSpaceId } : {}),
        focus: false,
      }),
    )
  },
  async renameSpace(connection, spaceId, label) {
    label = name(label)
    await requireSpace(connection, spaceId)
    await requestHerdr(connection, 'workspace.rename', { workspace_id: spaceId, label })
  },
  async closeSpace(connection, spaceId) {
    const space = await requireSpace(connection, spaceId)
    await closeTerminals(
      (terminal) => terminal.connectionId === connection.id && terminal.spaceId === spaceId,
    )
    await requestHerdr(connection, 'workspace.close', { workspace_id: spaceId })
    // Membership can change while the close is in flight. Never remove a tab
    // that survived in another space, or infer removal from a failed discovery.
    let after
    try {
      after = await resources(connection)
    } catch {
      return []
    }
    const remaining = new Set(
      after.spaces.flatMap((space) => space.windows.map((window) => window.id)),
    )
    return space.windows.map((window) => window.id).filter((id) => !remaining.has(id))
  },
  async createWindow(connection, spaceId, label) {
    await requireSpace(connection, spaceId)
    return createdWindow(
      await requestHerdr(connection, 'tab.create', {
        workspace_id: spaceId,
        ...(label?.trim() ? { label: name(label) } : {}),
        focus: false,
      }),
    )
  },
  async renameWindow(connection, spaceId, windowId, label) {
    label = name(label)
    await requireSpace(connection, spaceId, windowId)
    await requestHerdr(connection, 'tab.rename', { tab_id: windowId, label })
  },
  async closeWindow(connection, spaceId, windowId) {
    await requireSpace(connection, spaceId, windowId)
    await closeTerminals(
      (terminal) => terminal.connectionId === connection.id && terminal.windowId === windowId,
    )
    await requestHerdr(connection, 'tab.close', { tab_id: windowId })
  },
  async openTerminal(connection, spaceId, windowId) {
    const sockets = await connectedHerdrSockets(connection)
    // An open window follows its connection for the titles.
    const titles = titlesOf(connection)
    const following = followRuntime(connection, watch, { snapshot() {}, failed() {} })
    const { cleanup } = trackTerminal(connection, spaceId, windowId, () =>
      following[Symbol.dispose](),
    )
    return {
      connect: (cols, rows) =>
        createHerdrClient({
          socketPath: typeof sockets.client === 'string' ? sockets.client : '',
          ...(typeof sockets.client === 'string' ? {} : { socket: sockets.client }),
          tabId: windowId,
          cols,
          rows,
          readSelection: (params) => {
            if (typeof sockets.api !== 'string')
              throw new Error('herdr API selection is unavailable over Connect')
            return herdrApiRequest(sockets.api, 'pane.selection.read', params)
          },
          titles,
        }),
      cleanup,
    }
  },
}
