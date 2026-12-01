// The herdr runtime: its sockets, resources, operations and windows.
import { ensureSocketTunnel } from '../ssh-tunnels.ts'
import type { Source } from '../state.ts'
import { createHerdrClient } from '../herdr/client.ts'
import { PaneTitles, paneTitle, type PaneRecord } from '../herdr/pane-titles.ts'
import { watchHerdr } from './watch.ts'
import { followSource, type StartWatch } from '../source-follow.ts'
import {
  HerdrApiError,
  herdrApiRequest,
  localHerdrSockets,
  parseHerdrSockets,
  validateHerdrLocation,
  type HerdrSockets,
} from '../herdr/api.ts'
import { aggregateStatus, herdrStatus } from '../../shared/status.ts'
import { validateSource } from '../source-command.ts'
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

async function discoverHerdrSockets(source: Source, signal?: AbortSignal): Promise<HerdrSockets> {
  signal?.throwIfAborted()
  validateHerdrLocation(source)
  if (source.transport === 'local') return localHerdrSockets(source)
  const location = { herdrSocket: source.herdrSocket, herdrSession: source.herdrSession }
  return parseHerdrSockets(
    await runOperation(source, 'herdr-sockets', [JSON.stringify(location)], { signal }),
  )
}

async function connectedHerdrSockets(source: Source, signal?: AbortSignal): Promise<HerdrSockets> {
  const paths = await rememberEndpoint(source, () => discoverHerdrSockets(source, signal))
  signal?.throwIfAborted()
  if (source.transport === 'local') return paths
  const tunnel = await ensureSocketTunnel({
    ...tunnelRequest(source, { 'herdr.sock': paths.api, 'herdr-client.sock': paths.client }),
    signal,
  })
  return { api: tunnel.sockets['herdr.sock']!, client: tunnel.sockets['herdr-client.sock']! }
}

/** Pane titles of each followed herdr source, as its watch is told them. */
const followedTitles = new Map<string, PaneTitles>()
onRelease((sourceId) => {
  for (const [id, titles] of followedTitles)
    if (sourceId === undefined || id === sourceId) {
      followedTitles.delete(id)
      titles.clear()
    }
})
function titlesOf(source: Source): PaneTitles {
  let titles = followedTitles.get(source.id)
  if (!titles) followedTitles.set(source.id, (titles = new PaneTitles()))
  return titles
}

const watch: StartWatch<RuntimeListing> = async (source, handlers, signal) => {
  validateSource(source)
  const titles = titlesOf(source)
  try {
    const { api } = await connectedHerdrSockets(source, signal)
    const watching = watchHerdr(api, {
      snapshot: (result, readAt) => handlers.snapshot(listing(source, result), readAt),
      pane: (record) => titles.update(record),
      ended(error) {
        // What it said may be out of date, and it may listen elsewhere when it is back.
        titles.clear()
        forgetEndpoint(source)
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
    forgetEndpoint(source)
    throw error
  }
}

async function requestHerdr(
  source: Source,
  method: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
  timeoutMs?: number,
  /** Input's last check, as the request is issued. */
  ready?: () => void,
) {
  validateSource(source)
  return holding(source, async () => {
    try {
      const { api } = await connectedHerdrSockets(source, signal)
      ready?.()
      return await herdrApiRequest(api, method, params, { signal, timeoutMs })
    } catch (error) {
      // Only a server that was not reached may listen elsewhere now.
      if (!(error instanceof HerdrApiError) && !signal?.aborted) forgetEndpoint(source)
      throw error
    }
  })
}

function name(value: string): string {
  if (!value.trim() || value.length > 100 || /[\x00-\x1f\x7f]/u.test(value))
    throw new Error('Name must contain 1–100 characters without control characters')
  return value.trim()
}

async function resources(source: Source, signal?: AbortSignal): Promise<RuntimeListing> {
  return listing(source, await requestHerdr(source, 'session.snapshot', {}, signal))
}

/** What Canvas lists of a `session.snapshot`. */
function listing(source: Source, response: Record<string, unknown>): RuntimeListing {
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
  // A followed source's titles may be newer than this snapshot: per pane, the newer wins.
  const titles = followedTitles.get(source.id)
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

async function requireSpace(source: Source, spaceId: string, windowId?: string) {
  const { spaces } = await resources(source)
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
async function paneStatus(source: Source, pane: string, signal?: AbortSignal) {
  try {
    const result = await requestHerdr(source, 'pane.get', { pane_id: pane }, signal)
    return String((result.pane as { agent_status?: unknown }).agent_status ?? 'unknown')
  } catch (error) {
    if (error instanceof HerdrApiError && /not found/u.test(error.message)) return
    throw error
  }
}
/** Core's wait, as far as herdr can tell: its agent status, checked twice a second. */
async function waitForStatus(
  source: Source,
  pane: string,
  seconds: number,
  signal: AbortSignal,
): Promise<WaitOutcome> {
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    const status = await paneStatus(source, pane, signal)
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
  async read(source, pane, lines, signal) {
    const result = await requestHerdr(
      source,
      'pane.read',
      {
        pane_id: pane,
        source: 'recent',
        format: 'text',
        ...(lines !== undefined ? { lines } : {}),
      },
      signal,
    )
    const read = result.read as { text?: unknown; truncated?: unknown }
    return { text: String(read.text ?? ''), complete: read.truncated !== true }
  },
  async send(source, pane, text, { wait, timeout }, { signal, ready }) {
    const status = await paneStatus(source, pane, signal)
    await requestHerdr(
      source,
      'pane.send_input',
      { pane_id: pane, text, keys: ['enter'] },
      signal,
      undefined,
      ready,
    )
    return {
      status: status === 'unknown' ? null : (status ?? null),
      ...(wait
        ? { wait: await waitForStatus(source, pane, timeout ?? DEFAULT_WAIT_SECONDS, signal) }
        : {}),
    }
  },
  async keys(source, pane, keys, _caller, { signal, ready }) {
    await requestHerdr(source, 'pane.send_keys', { pane_id: pane, keys }, signal, undefined, ready)
  },
  async wait(source, pane, { timeout, output }, signal) {
    const seconds = timeout ?? DEFAULT_WAIT_SECONDS
    if (output === undefined) return waitForStatus(source, pane, seconds, signal)
    try {
      await requestHerdr(
        source,
        'pane.wait_for_output',
        {
          pane_id: pane,
          source: 'recent',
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
  async interrupt(source, pane, _timeout, { signal, ready }) {
    const status = await paneStatus(source, pane, signal)
    const key = status && status !== 'unknown' ? 'esc' : 'ctrl+c'
    await requestHerdr(
      source,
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
  async version(source, signal) {
    const { serverVersion } = await resources(source, signal)
    if (!serverVersion) throw new Error('Herdr did not report a server version')
    return serverVersion
  },
  resources: (source) => resources(source),
  nativeSocket: async (source) =>
    (await rememberEndpoint(source, () => discoverHerdrSockets(source))).api,
  watch,
  async createSpace(source, label, sourceSpaceId) {
    if (sourceSpaceId) await requireSpace(source, sourceSpaceId)
    return createdWindow(
      await requestHerdr(source, 'workspace.create', {
        ...(label?.trim() ? { label: name(label) } : {}),
        ...(sourceSpaceId ? { source_workspace_id: sourceSpaceId } : {}),
        focus: false,
      }),
    )
  },
  async renameSpace(source, spaceId, label) {
    label = name(label)
    await requireSpace(source, spaceId)
    await requestHerdr(source, 'workspace.rename', { workspace_id: spaceId, label })
  },
  async closeSpace(source, spaceId) {
    const space = await requireSpace(source, spaceId)
    await closeTerminals(
      (terminal) => terminal.sourceId === source.id && terminal.spaceId === spaceId,
    )
    await requestHerdr(source, 'workspace.close', { workspace_id: spaceId })
    // Membership can change while the close is in flight. Never remove a tab
    // that survived in another space, or infer removal from a failed discovery.
    let after
    try {
      after = await resources(source)
    } catch {
      return []
    }
    const remaining = new Set(
      after.spaces.flatMap((space) => space.windows.map((window) => window.id)),
    )
    return space.windows.map((window) => window.id).filter((id) => !remaining.has(id))
  },
  async createWindow(source, spaceId, label) {
    await requireSpace(source, spaceId)
    return createdWindow(
      await requestHerdr(source, 'tab.create', {
        workspace_id: spaceId,
        ...(label?.trim() ? { label: name(label) } : {}),
        focus: false,
      }),
    )
  },
  async renameWindow(source, spaceId, windowId, label) {
    label = name(label)
    await requireSpace(source, spaceId, windowId)
    await requestHerdr(source, 'tab.rename', { tab_id: windowId, label })
  },
  async closeWindow(source, spaceId, windowId) {
    await requireSpace(source, spaceId, windowId)
    await closeTerminals(
      (terminal) => terminal.sourceId === source.id && terminal.windowId === windowId,
    )
    await requestHerdr(source, 'tab.close', { tab_id: windowId })
  },
  async openTerminal(source, spaceId, windowId) {
    const sockets = await connectedHerdrSockets(source)
    // An open window follows its source for the titles.
    const titles = titlesOf(source)
    const following = followSource(source, watch, { snapshot() {}, failed() {} })
    const { cleanup } = trackTerminal(source, spaceId, windowId, () => following[Symbol.dispose]())
    return {
      connect: (cols, rows) =>
        createHerdrClient({
          socketPath: sockets.client,
          tabId: windowId,
          cols,
          rows,
          readSelection: (params) => herdrApiRequest(sockets.api, 'pane.selection.read', params),
          titles,
        }),
      cleanup,
    }
  },
}
