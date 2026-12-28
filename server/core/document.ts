// The herdr-app document: the spaces, tabs and panes a core stores, and what Canvas shows of them.
import { RequestError } from '../errors.ts'
import { randomUUID } from 'node:crypto'
import { aggregateStatus, type ProgramStatus } from '../../shared/status.ts'
import type { WindowMetadata } from '../../shared/window-metadata.ts'
import type { PaneSurfaceSplit, SurfaceRect } from '../herdr/wire.ts'

export interface CoreTerminal {
  address: string
  name?: string | null
  labels: Record<string, string>
  status?: { state: string; app?: string; title?: string; msg?: string } | null
  turn: number
  state: string
  cols: number
  rows: number
  cwd: string
  foreground?: { cwd?: string; name?: string; argv?: string[] } | null
  title?: string
  reason?: string | null
  [key: string]: unknown
}
export interface CoreNode {
  id: string
  type: string
  content?: { terminal?: string; mod?: string; [key: string]: unknown }
  children?: CoreNode[]
  floating?: Array<{
    id: string
    content: CoreNode['content']
    edge?: string
    hidden?: boolean
    [key: string]: unknown
  }>
  active?: string
  title?: string
  hidden?: boolean
  size?: { px?: number; weight?: number }
  [key: string]: unknown
}
export interface CoreTab {
  id: string
  name: string
  root: CoreNode
  [key: string]: unknown
}
export interface CoreSpace {
  id: string
  name: string
  folder: string
  tabs: CoreTab[]
  [key: string]: unknown
}
export interface CoreDocument {
  spaces: CoreSpace[]
  [key: string]: unknown
}
export interface CoreSnapshot {
  coreId: string
  document: CoreDocument
  documentVersion: number
  terminals: CoreTerminal[]
}
export interface CorePane {
  id: string
  terminal?: string
  title?: string
  node: CoreNode
}
export interface ProjectedCorePane {
  id: string
  terminal?: string
  title?: string
  unsupported?: string
  rect: SurfaceRect
}
export interface CoreProjection {
  panes: ProjectedCorePane[]
  splits: PaneSurfaceSplit[]
}

export const text = (value: unknown) => (typeof value === 'string' ? value : '')
export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const pathIndex = (index: number): boolean[] => [...Array<boolean>(index).fill(true), false]
export function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1000 &&
    !/[\x00-\x1f\x7f]/u.test(value)
  )
}
export function label(value: string): string {
  const result = value.trim()
  if (result.length > 100 || /[\x00-\x1f\x7f]/u.test(result))
    throw new RequestError(
      400,
      'Name must contain at most 100 characters without control characters',
    )
  return result
}
function validateNode(value: unknown, ids: Set<string>, depth = 0): asserts value is CoreNode {
  if (
    !object(value) ||
    !validId(value.id) ||
    typeof value.type !== 'string' ||
    depth > 64 ||
    ids.size >= 4096 ||
    ids.has(value.id)
  )
    throw new Error('Unsupported herdr-app layout node')
  ids.add(value.id)
  if (value.type === 'block' && !object(value.content)) throw new Error('Invalid herdr-app block')
  if (value.children !== undefined) {
    if (!Array.isArray(value.children)) throw new Error('Invalid herdr-app layout children')
    for (const child of value.children) validateNode(child, ids, depth + 1)
  }
  if (value.floating !== undefined) {
    if (!Array.isArray(value.floating)) throw new Error('Invalid herdr-app floating blocks')
    for (const item of value.floating) {
      if (!object(item) || !validId(item.id) || !object(item.content) || ids.has(item.id))
        throw new Error('Invalid herdr-app floating block')
      ids.add(item.id)
    }
  }
}

/** Keep the opaque document intact. Validating understood fields never drops unknown ones. */
export function parseDocument(value: unknown): CoreDocument {
  if (value === null || value === undefined) return { spaces: [] }
  if (!object(value) || (value.spaces !== undefined && !Array.isArray(value.spaces)))
    throw new Error('Invalid herdr-app document')
  const doc = structuredClone(value) as unknown as CoreDocument
  doc.spaces ??= []
  const ids = new Set<string>()
  const layoutIds = new Set<string>()
  for (const space of doc.spaces) {
    if (
      !object(space) ||
      !validId(space.id) ||
      layoutIds.has(space.id) ||
      !Array.isArray(space.tabs)
    )
      throw new Error('Invalid herdr-app space')
    layoutIds.add(space.id)
    space.name = text(space.name)
    space.folder = text(space.folder)
    for (const tab of space.tabs) {
      if (!object(tab) || !validId(tab.id) || layoutIds.has(tab.id))
        throw new Error('Invalid herdr-app tab')
      layoutIds.add(tab.id)
      tab.name = text(tab.name)
      validateNode(tab.root, ids)
    }
  }
  return doc
}

export function panes(tab: CoreTab): CorePane[] {
  const result: CorePane[] = []
  const walk = (node: CoreNode) => {
    if (node.type === 'block' || !['row', 'column', 'stack'].includes(node.type))
      result.push({
        id: node.id,
        terminal: localTerminal(node.content?.terminal),
        title: node.title,
        node,
      })
    for (const child of node.children || []) walk(child)
    for (const item of node.floating || [])
      result.push({
        id: item.id,
        terminal: localTerminal(item.content?.terminal),
        node: { ...item, type: 'block' },
      })
  }
  walk(tab.root)
  return result
}

/** The addresses of the terminals a tab shows. */
export function terminalsOf(tab: CoreTab): string[] {
  return panes(tab).flatMap((pane) => pane.terminal ?? [])
}

/** An address with a machine in it belongs to another Connection. */
export function localTerminal(value: unknown): string | undefined {
  return validId(value) && !value.includes('/') ? value : undefined
}

/** An agent started outside Canvas can have no shared seen turn yet. */
export function seenTurn(terminal: CoreTerminal) {
  const value = terminal.labels['herdr.seen']
  return value !== undefined && /^\d+$/u.test(value) ? Number(value) : undefined
}

export function coreStatus(terminal?: CoreTerminal): ProgramStatus {
  if (!terminal?.status?.state) return 'unknown'
  const word = terminal.status.state
  if (word === 'blocked' || word === 'error') return 'attention'
  if (word === 'working') return 'working'
  return terminal.turn > (seenTurn(terminal) ?? 0) ? 'done' : 'idle'
}

export function coreWindowMetadata(
  snapshot: CoreSnapshot,
  tabId: string,
  focusedPane?: string,
): WindowMetadata | undefined {
  const space = snapshot.document.spaces.find((space) => space.tabs.some((tab) => tab.id === tabId))
  const tab = space?.tabs.find((tab) => tab.id === tabId)
  if (!tab) return
  const all = panes(tab)
  const metadata = all.map((pane, index) => {
    const terminal = snapshot.terminals.find((item) => item.address === pane.terminal)
    const status = coreStatus(terminal)
    const turn = terminal?.turn ?? 0
    return {
      id: pane.id,
      name: pane.title || terminal?.name || pane.terminal || `Pane ${index + 1}`,
      active: pane.id === (focusedPane || all[0]?.id),
      status,
      ...(pane.terminal ? { nativeTerminalAddress: pane.terminal } : {}),
      ...(terminal?.status?.app ? { agent: terminal.status.app } : {}),
      terminalTitle: terminal?.title || '',
      stateSequence: turn,
      ...((status === 'done' || status === 'idle') && turn > 0
        ? { completion: { bootId: snapshot.coreId, sequence: turn } }
        : {}),
    }
  })
  return {
    id: tab.id,
    name: tab.name || String(space!.tabs.indexOf(tab) + 1),
    bootId: snapshot.coreId,
    readAuthority: 'native',
    panes: metadata,
    status: aggregateStatus(metadata.map((pane) => pane.status)),
  }
}

function unsupportedReason(node: CoreNode): string {
  if (typeof node.content?.terminal === 'string')
    return 'Connect this machine as a separate Canvas SSH connection'
  if (typeof node.content?.mod === 'string') return `Herdr mod: ${node.content.mod}`
  return `Unsupported Herdr block: ${node.type}`
}

function projectPane(node: CoreNode, rect: SurfaceRect): ProjectedCorePane {
  const terminal = localTerminal(node.content?.terminal)
  return {
    id: node.id,
    ...(terminal ? { terminal } : {}),
    title: node.title,
    ...(!terminal ? { unsupported: unsupportedReason(node) } : {}),
    rect,
  }
}

function floatingRect(rect: SurfaceRect, item: NonNullable<CoreNode['floating']>[number]) {
  const side = item.edge === 'left' || item.edge === 'right' || !item.edge
  const width = side ? Math.max(1, Math.floor(rect.width / 2)) : rect.width
  const height = side ? rect.height : Math.max(1, Math.floor(rect.height / 2))
  return {
    x: rect.x + (item.edge === 'right' || !item.edge ? rect.width - width : 0),
    y: rect.y + (item.edge === 'bottom' ? rect.height - height : 0),
    width,
    height,
  }
}

function projectSplit(
  rect: SurfaceRect,
  horizontal: boolean,
  entries: { child: CoreNode; index: number }[],
  path: boolean[],
  result: CoreProjection,
) {
  const children = entries.map((item) => item.child)
  const total = horizontal ? rect.width : rect.height
  const count = Math.min(children.length, Math.floor((total + 1) / 2))
  const shown = children.slice(0, count)
  const available = Math.max(count, total - Math.max(0, count - 1))
  const weights = shown.map((child) => Math.max(0.01, Number(child.size?.weight) || 1))
  const sum = weights.reduce((a, b) => a + b, 0)
  let offset = 0,
    used = 0
  for (const [index, child] of shown.entries()) {
    const next =
      index === count - 1
        ? available
        : Math.max(
            used + 1,
            Math.min(
              available - (count - index - 1),
              Math.round(
                (available * weights.slice(0, index + 1).reduce((a, b) => a + b, 0)) / sum,
              ),
            ),
          )
    const extent = next - used
    const childRect = horizontal
      ? { ...rect, x: rect.x + offset, width: extent }
      : { ...rect, y: rect.y + offset, height: extent }
    const childPath = [...path, ...pathIndex(entries[index]!.index)]
    walkNode(result, child, childRect, childPath)
    offset += extent
    used = next
    if (index < count - 1) {
      const hit = horizontal
        ? { x: rect.x + offset, y: rect.y, width: 1, height: rect.height }
        : { x: rect.x, y: rect.y + offset, width: rect.width, height: 1 }
      result.splits.push({
        direction: horizontal ? 'Horizontal' : 'Vertical',
        pos: horizontal ? hit.x : hit.y,
        area: rect,
        hit_rect: hit,
        path: childPath,
      })
      offset++
    }
  }
}

function walkNode(result: CoreProjection, node: CoreNode, rect: SurfaceRect, path: boolean[] = []) {
  if (node.hidden || rect.width < 1 || rect.height < 1) return
  const entries = (node.children || []).flatMap((child, index) =>
    child.hidden ? [] : [{ child, index }],
  )
  if (node.type === 'row' || node.type === 'column')
    projectSplit(rect, node.type === 'row', entries, path, result)
  else if (node.type === 'stack') {
    const children = entries.map((item) => item.child)
    const active = children.find((child) => child.id === node.active) || children[0]
    if (active)
      walkNode(result, active, rect, [...path, ...pathIndex((node.children || []).indexOf(active))])
  } else result.panes.push(projectPane(node, rect))
  for (const item of node.floating || []) {
    if (item.hidden) continue
    walkNode(result, { ...item, type: 'block' }, floatingRect(rect, item), path)
  }
}

/** Project shared structure into cells; app pixel decoration stays presentation-local. */
export function projectTab(
  tab: CoreTab,
  cols: number,
  rows: number,
  zoomedPane?: string,
): CoreProjection {
  const result: CoreProjection = { panes: [], splits: [] }
  const bounds = { x: 0, y: 0, width: cols, height: rows }
  const found = zoomedPane && panes(tab).find((pane) => pane.id === zoomedPane)
  if (found) walkNode(result, { ...found.node, hidden: false, floating: [] }, bounds)
  else walkNode(result, tab.root, bounds)
  return result
}

export const layoutChanged = () => new Error('Herdr layout changed; refresh and try again')
export function nodeAt(root: CoreNode, id: string): CoreNode | undefined {
  if (root.id === id) return root
  for (const child of root.children || []) {
    const found = nodeAt(child, id)
    if (found) return found
  }
  for (const item of root.floating || []) if (item.id === id) return item as unknown as CoreNode
}
function removeNode(root: CoreNode, id: string): boolean {
  const before = root.children?.length
  if (root.children) root.children = root.children.filter((child) => child.id !== id)
  if (root.children?.length !== before) return true
  const floats = root.floating?.length
  if (root.floating) root.floating = root.floating.filter((child) => child.id !== id)
  if (root.floating?.length !== floats) return true
  const removed = (root.children || []).some((child) => removeNode(child, id))
  if (removed && root.children)
    root.children = root.children.filter(
      (child) =>
        !['row', 'column', 'stack'].includes(child.type) ||
        (child.children?.length || 0) > 0 ||
        (child.floating?.length || 0) > 0,
    )
  return removed
}
/** Closes a pane, and the tab and space it leaves empty. */
export function closePane(
  doc: CoreDocument,
  space: CoreSpace,
  tab: CoreTab,
  paneId: string,
): boolean {
  if (tab.root.id === paneId) tab.root = { id: tab.id, type: 'row', children: [] }
  else if (!removeNode(tab.root, paneId)) return false
  if (!panes(tab).length) closeTab(doc, space, tab)
  return true
}
export function closeTab(doc: CoreDocument, space: CoreSpace, tab: CoreTab) {
  space.tabs = space.tabs.filter((item) => item !== tab)
  if (!space.tabs.length) doc.spaces = doc.spaces.filter((item) => item !== space)
}
function terminalNode(address: string): CoreNode {
  return { id: `p-${randomUUID()}`, type: 'block', content: { terminal: address } }
}
/** Puts a node and a new terminal side by side in the node's place. */
export function splitNode(node: CoreNode, type: 'row' | 'column', address: string) {
  if (node.type !== 'block') throw new Error('This Herdr layout cannot be split here')
  const old = { ...node }
  for (const key of Object.keys(node)) delete node[key]
  Object.assign(node, {
    id: `split-${randomUUID()}`,
    type,
    children: [old, terminalNode(address)],
  })
}
export function tabNode(id: string, name: string, address: string): CoreTab {
  return { id, name, root: { id, type: 'row', children: [terminalNode(address)] } }
}

/** The space an edit is for, in the document it is applied to. */
export function spaceIn(doc: CoreDocument, spaceId: string): CoreSpace {
  const space = doc.spaces.find((space) => space.id === spaceId)
  if (!space) throw layoutChanged()
  return space
}
export function tabIn(space: CoreSpace, tabId: string): CoreTab {
  const tab = space.tabs.find((tab) => tab.id === tabId)
  if (!tab) throw layoutChanged()
  return tab
}
