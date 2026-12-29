// Canvases: their cards, the notes those show, and the sizes and read marks of windows, which every
// canvas shares.
import { randomBytes, randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { assetCardSize } from '../shared/assets.ts'
import { CARD_REMOVAL_UNDO_MS, type CardRemovalResponse } from '../shared/card-removal.ts'
import { newId } from '../shared/ids.ts'
import { layoutFields, type LayoutUpdate } from '../shared/layout.ts'
import { isSystemCanvas, MAX_CANVAS_ITEMS } from '../shared/system-canvases.ts'
import { defaultTerminalCell } from '../shared/settings.ts'
import { defaultWindowSize, normalTerminalGrid } from '../shared/window-size.ts'
import {
  canvasSchema,
  defaultNoteLayout,
  isTerminalNode,
  LayoutConflict,
  nodeLayoutSchema,
  noteCardSchema,
  noteDocument,
  type Canvas,
  type CanvasNode,
  type CanvasView,
  type Note,
  type NoteNode,
  type NoteNodeView,
  type WindowSize,
} from './model.ts'
import { RequestError } from './errors.ts'
import type { Store } from './state.ts'

/** A card and its place among a canvas's cards, which decides what covers what. */
export interface PlacedCard {
  canvasId: string
  index: number
  node: CanvasNode
}

/** A card a person removed, which the same session may put back for a while. */
interface RemovedCard extends PlacedCard {
  sessionId: string
  expiresAt: number
  restored: boolean
}

const positionSchema = nodeLayoutSchema.pick({ x: true, y: true })

export class CanvasRecords {
  private readonly store
  private readonly removals = new Map<string, RemovedCard>()
  /** Read marks only move forward, whatever the clock does. */
  private lastRead: number

  constructor(store: Store) {
    this.store = store
    this.lastRead = Math.max(0, ...this.windowReads().map(({ at }) => at))
    store.on('sessions', () =>
      this.forgetRemovals((item) => !store.access.hasSession(item.sessionId)),
    )
  }

  // Canvases.
  get(id: string): Canvas | undefined {
    return this.store.get<Canvas>('canvas', id)
  }

  /** Every canvas people made; a system canvas is only its background. */
  list(): Canvas[] {
    return this.store.list<Canvas>('canvas').filter((canvas) => !isSystemCanvas(canvas.id))
  }

  /** Saves a whole canvas as its caller composed it; a new one is given an id. */
  save(input: z.infer<typeof canvasSchema>): Canvas {
    using transaction = this.store.begin()
    for (const node of input.nodes) {
      // A canvas refers to its notes; it never holds their content.
      if (node.type === 'note') noteCardSchema.parse(node)
      if (!isTerminalNode(node) && !this.exists(node))
        throw new RequestError(404, node.type === 'note' ? 'Note not found' : 'Asset not found')
    }
    const canvas = {
      ...input,
      id: input.id ?? newId('canvas', randomBytes(12)),
      nodes: input.nodes.map((node) => this.sized(node)),
    }
    this.write(canvas)
    transaction.commit()
    this.store.publish()
    return canvas
  }

  /** Writes a canvas exactly as given, inside the caller's transaction. */
  private write(canvas: Canvas) {
    this.store.upsert('canvas', canvas.id, canvas)
  }

  remove(id: string) {
    this.store.erase('canvas', id)
    this.forgetRemovals((item) => item.canvasId === id)
    this.store.presence.forgetCanvas(id)
    this.store.publish()
  }

  /** A canvas with what its cards show; cards whose Asset or note is gone are left out. */
  view(canvas: Canvas): CanvasView {
    return this.viewWith(canvas, this.cardAssets([canvas]), (id) => this.note(id))
  }

  /** Every canvas as `view` shows one, and the notes no canvas shows. */
  views(): { canvases: CanvasView[]; unplacedNotes: NoteNodeView[] } {
    const canvases = this.list(),
      assets = this.cardAssets(canvases),
      notes = new Map(this.notes().map((note) => [note.id, note]))
    const placed = new Set(canvases.flatMap((canvas) => canvas.nodes.map((node) => node.id)))
    return {
      canvases: canvases.map((canvas) => this.viewWith(canvas, assets, (id) => notes.get(id))),
      unplacedNotes: [...notes.values()]
        .filter((note) => !placed.has(note.id))
        .map((note) => ({
          ...defaultNoteLayout,
          ...note,
          attachments: this.store.contents.attachments(note.id),
        })),
    }
  }

  /** The Assets these canvases show as cards, by id. */
  private cardAssets(canvases: Canvas[]) {
    const ids = new Set(
      canvases.flatMap((canvas) =>
        canvas.nodes.flatMap((node) => (node.type === 'asset' ? [node.id] : [])),
      ),
    )
    return new Map(this.store.assets.many([...ids]).map((asset) => [asset.id, asset]))
  }

  private viewWith(
    canvas: Canvas,
    assets: ReturnType<CanvasRecords['cardAssets']>,
    noteOf: (id: string) => Note | undefined,
  ): CanvasView {
    return {
      ...canvas,
      nodes: canvas.nodes.flatMap((node): CanvasView['nodes'] => {
        if (node.type === 'asset') {
          const asset = assets.get(node.id)
          return asset ? [{ ...node, asset }] : []
        }
        if (node.type === 'note') {
          const note = noteOf(node.id)
          if (!note) return []
          return [{ ...node, ...note, attachments: this.store.contents.attachments(node.id) }]
        }
        return [{ ...node, ...this.windowSize(node.id) }]
      }),
      background: this.store.contents.canvasBackground(canvas.id),
    }
  }

  /** Compare only edited geometry, then publish one committed layout snapshot. */
  applyLayout(id: string, changes: LayoutUpdate[]): Canvas {
    let normalGeometryChanged = false
    using transaction = this.store.begin()
    const canvas = this.get(id)
    if (!canvas) throw new RequestError(404, 'Canvas not found')
    const pending = new Map(changes.map((change) => [change.id, change]))
    if (pending.size !== changes.length) throw new RequestError(400, 'Duplicate layout node')
    for (const node of canvas.nodes) {
      const change = pending.get(node.id)
      if (!change) continue
      pending.delete(node.id)
      const geometry = this.sized(node)
      for (const field of layoutFields) {
        const expected = change.expected?.[field],
          value = change[field]
        if (expected !== undefined && geometry[field] !== expected && geometry[field] !== value)
          throw new LayoutConflict()
        if (value !== undefined) node[field] = value
      }
      if (isTerminalNode(node) && (change.width !== undefined || change.height !== undefined)) {
        const { width = geometry.width, height = geometry.height } = change
        if (width !== geometry.width || height !== geometry.height) normalGeometryChanged = true
        this.setWindowSize(node.id, { width, height })
      }
    }
    if (pending.values().some((change) => change.expected)) throw new LayoutConflict()
    const result: Canvas = { ...canvasSchema.parse(canvas), id }
    this.write(result)
    transaction.commit()
    this.store.publish(normalGeometryChanged)
    return result
  }

  // Cards.
  /** Whether what the card shows still exists. */
  exists({ type, id }: CanvasNode): boolean {
    if (type === 'terminal') return !!this.store.directory.find(id)
    return type === 'asset' ? !!this.store.assets.get(id) : this.hasNote(id)
  }

  /** The card at its window's size, which every canvas showing that window shares. */
  sized<Node extends CanvasNode>(node: Node): Node {
    return isTerminalNode(node) ? { ...node, ...this.windowSize(node.id) } : node
  }

  /**
   * Puts a card on a canvas, inside the caller's transaction, unless the canvas already shows the
   * same content or holds as many cards as it may.
   */
  insertCard(
    canvas: Canvas,
    node: CanvasNode,
    index = canvas.nodes.length,
  ): 'added' | 'present' | 'full' {
    if (canvas.nodes.some((item) => item.id === node.id)) return 'present'
    if (canvas.nodes.length >= MAX_CANVAS_ITEMS) return 'full'
    canvas.nodes.splice(index, 0, node)
    this.write(canvas)
    return 'added'
  }

  /** `insertCard` for a card someone asked for: a full canvas refuses it. Says whether it was added. */
  private addCard(canvas: Canvas, node: CanvasNode, index?: number): boolean {
    const outcome = this.insertCard(canvas, node, index)
    if (outcome === 'full') throw new RequestError(400, 'Canvas contains too many items')
    return outcome === 'added'
  }

  /** Takes these cards off every canvas, inside the caller's transaction, and says where they were. */
  dropCards(matches: (node: CanvasNode) => boolean): PlacedCard[] {
    return this.list().flatMap((canvas) => {
      const dropped = canvas.nodes.flatMap((node, index) =>
        matches(node) ? [{ canvasId: canvas.id, index, node }] : [],
      )
      if (dropped.length)
        this.write({ ...canvas, nodes: canvas.nodes.filter((node) => !matches(node)) })
      return dropped
    })
  }

  /** Shows a card of one canvas on another, sharing its content. */
  addReference(
    sourceCanvasId: string,
    nodeId: string,
    targetCanvasId: string,
    position: { x: number; y: number },
  ): { canvas: Canvas; added: boolean } {
    if (isSystemCanvas(sourceCanvasId) || isSystemCanvas(targetCanvasId))
      throw new RequestError(403, 'System canvases are read-only')
    const { x, y } = positionSchema.parse(position)
    using transaction = this.store.begin()
    const source = this.get(sourceCanvasId),
      canvas = this.get(targetCanvasId)
    if (!source || !canvas) throw new RequestError(404, 'Canvas not found')
    const node = source.nodes.find((item) => item.id === nodeId)
    if (!node || node.type === 'terminal') throw new RequestError(404, 'Shareable card not found')
    if (node.type === 'asset' && !this.exists(node)) throw new RequestError(404, 'Asset not found')
    const added = this.addCard(canvas, { ...node, x, y })
    transaction.commit()
    if (added) this.store.publish()
    return { canvas, added }
  }

  /** Shows an Asset on a custom canvas, once; a second request keeps the existing card. */
  addAssetCard(canvasId: string, assetId: string, position: { x: number; y: number }): Canvas {
    using transaction = this.store.begin()
    const canvas = this.placeAssetCard(canvasId, assetId, position)
    transaction.commit()
    this.store.publish()
    return canvas
  }

  /** `addAssetCard` inside the caller's transaction, which publishes it. */
  placeAssetCard(canvasId: string, assetId: string, { x, y }: { x: number; y: number }): Canvas {
    const canvas = this.get(canvasId)
    if (!canvas || isSystemCanvas(canvasId)) throw new RequestError(404, 'Canvas not found')
    const position = positionSchema.parse({ x, y })
    const node = { id: assetId, type: 'asset' as const, ...position, ...assetCardSize }
    if (!this.exists(node)) throw new RequestError(404, 'Asset not found')
    this.addCard(canvas, node)
    return canvas
  }

  removeCard(
    canvasId: string,
    nodeId: string,
    sessionId: string,
  ): CardRemovalResponse<Canvas> | undefined {
    if (isSystemCanvas(canvasId) || !this.store.access.hasSession(sessionId)) return
    const canvas = this.get(canvasId)
    if (!canvas) return
    const index = canvas.nodes.findIndex((node) => node.id === nodeId)
    if (index < 0) return { canvas, undo: null, lastReference: false }
    const node = canvas.nodes[index]!
    canvas.nodes.splice(index, 1)
    this.save(canvas)
    this.store.emit('unplace', canvasId, nodeId)
    const token = randomUUID(),
      expiresAt = Date.now() + CARD_REMOVAL_UNDO_MS
    this.removals.set(token, { canvasId, node, index, sessionId, expiresAt, restored: false })
    setTimeout(() => this.removals.delete(token), CARD_REMOVAL_UNDO_MS).unref()
    // Undo keeps a recoverable copy, but only live canvas references count here.
    // A terminal remains owned by its runtime even after its last canvas removal.
    // A note with no remaining cards stays in Notes.
    const lastReference =
      node.type === 'note' &&
      !this.list().some((canvas) => canvas.nodes.some((current) => current.id === node.id))
    return { canvas, undo: { token, remainingMs: CARD_REMOVAL_UNDO_MS }, lastReference }
  }

  restoreCard(canvasId: string, token: string, sessionId: string): Canvas | undefined {
    const item = this.removals.get(token)
    if (
      !item ||
      item.canvasId !== canvasId ||
      item.sessionId !== sessionId ||
      item.expiresAt <= Date.now() ||
      !this.store.access.hasSession(sessionId)
    )
      return
    const canvas = this.get(canvasId)
    if (!canvas || !this.exists(item.node)) return
    if (item.restored) return canvas
    const added = this.addCard(canvas, this.sized(item.node), item.index)
    item.restored = true
    if (added) this.store.publish()
    return canvas
  }

  private forgetRemovals(matches: (item: RemovedCard) => boolean) {
    for (const [token, item] of this.removals) if (matches(item)) this.removals.delete(token)
  }

  // Notes.
  note(id: string): Note | undefined {
    return this.store.get<Note>('note', id)
  }

  notes(): Note[] {
    return this.store.list<Note>('note')
  }

  hasNote(id: string): boolean {
    return !!this.store.db.prepare("SELECT 1 FROM documents WHERE kind='note' AND id=?").get(id)
  }

  /** Saves a note's content; a new one is given an id. */
  saveNote(input: Partial<Note>): Note {
    const note = noteDocument.parse({ ...input, id: input.id ?? newId('note', randomBytes(12)) })
    this.store.upsert('note', note.id, note)
    this.store.publish()
    return note
  }

  /** Create the document and its first placement together. All other cards reference that id. */
  createNoteCard(canvas: Canvas, note: NoteNode): Canvas {
    const { id, type, x, y, width, height } = note
    const card = { id, type, x, y, width, height }
    const result = {
      ...canvasSchema.parse({ ...canvas, nodes: [...canvas.nodes, card] }),
      id: canvas.id,
    }
    using transaction = this.store.begin()
    this.store.upsert('note', id, noteDocument.parse(note))
    this.write(result)
    transaction.commit()
    this.store.publish()
    return result
  }

  /** Deletes a note, its attachments and every card showing it. */
  removeNote(id: string) {
    using transaction = this.store.begin()
    this.store.erase('note', id)
    this.store.contents.releaseAttachments(id)
    this.dropCards((node) => node.id === id)
    transaction.commit()
    this.store.publish()
  }

  // Windows.
  windowSize(id: string): WindowSize {
    const stored = this.store.get<WindowSize>('window-size', id)
    return stored ? { width: stored.width, height: stored.height } : { ...defaultWindowSize }
  }

  windowSizes(): Record<string, WindowSize> {
    return Object.fromEntries(
      this.store
        .list<WindowSize & { id: string }>('window-size')
        .map(({ id, width, height }) => [id, { width, height }]),
    )
  }

  /** The window's grid as a canvas shows it, with `reserved` pixels above the terminal. */
  normalTerminalSize(id: string, reserved = 0) {
    return normalTerminalGrid(this.windowSize(id), defaultTerminalCell(), reserved)
  }

  /** Sizes a window; the owning canvas write publishes the combined geometry and layout. */
  setWindowSize(id: string, patch: Partial<WindowSize>) {
    const before = this.windowSize(id)
    const size = { ...before, ...patch }
    if (
      (before.width !== size.width || before.height !== size.height) &&
      this.store.automation.takeover({ terminalId: id })
    )
      throw new LayoutConflict()
    this.store.upsert('window-size', id, { id, ...size })
  }

  /** When each window was last read by a person. */
  windowReads() {
    return this.store.list<{ id: string; at: number }>('window-read')
  }

  markWindowRead(id: string) {
    if (!this.store.directory.find(id)) return
    this.lastRead = Math.max(Date.now(), this.lastRead + 1)
    this.store.upsert('window-read', id, { id, at: this.lastRead })
    this.store.publish()
  }

  /** Forgets what closed windows had on canvases, inside the caller's transaction. */
  forgetWindows(closed: ReadonlySet<string>) {
    this.dropCards((node) => closed.has(node.id))
    for (const id of closed) {
      this.store.erase('window-size', id)
      this.store.erase('window-read', id)
    }
  }
}
