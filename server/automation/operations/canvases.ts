import { assetCardSize } from '../../../shared/assets.ts'
import { isId, parseId } from '../../../shared/ids.ts'
import type { Operation } from '../../../shared/operations.ts'
import { isSystemCanvas, systemCanvases } from '../../../shared/system-canvases.ts'
import { canvasSchema, defaultNoteLayout, type CanvasNode } from '../../model.ts'
import { layoutSchema } from '../../routes/schemas.ts'
import { changedCard, edited, nodeMap, type Change } from '../edits.ts'
import { conflict, invalid, missing, Refused } from '../refused.ts'
import {
  assetOf,
  belowCards,
  canvasOf,
  ending,
  identifier,
  manage,
  nameOf,
  windowLabel,
  type OperationRequest,
  type OperationSpec,
} from './spec.ts'

/** The card the request names, by what it shows. */
function cardId({ args }: OperationRequest): string {
  const named = identifier.parse(args.card)
  const id = parseId('terminal', named) ?? parseId('asset', named) ?? parseId('note', named)
  if (!id) throw invalid()
  return id
}

/** A new card showing something the session may show. */
function newCard(request: OperationRequest, id: string): CanvasNode {
  const { canvases, directory } = request.store
  if (isId('asset', id))
    return { id: assetOf(request, id).id, type: 'asset', ...assetCardSize, x: 0, y: 0 }
  if (isId('terminal', id)) {
    if (!directory.find(id)) throw missing()
    return { id, type: 'terminal', ...canvases.windowSize(id), x: 0, y: 0 }
  }
  if (!canvases.hasNote(id)) throw missing()
  return { id, ...defaultNoteLayout }
}

/** A card as the session left it: one someone else changed or removed since refuses. */
function own(change: Change, node: CanvasNode | undefined): CanvasNode {
  if (!node || changedCard(change, node)) throw conflict('card')
  return node
}

export const canvases = {
  'canvases.ls': {
    target: 'none',
    run: ({ store }) => ({
      canvases: [
        ...systemCanvases.map((id) => ({ id, name: id, kind: id, editable: false })),
        ...store.canvases.list().map(({ id, name, nodes }) => ({
          id,
          name,
          kind: 'custom',
          editable: true,
          count: nodes.length,
        })),
      ],
    }),
  },
  'canvases.show': {
    target: 'canvas',
    heldCovers: true,
    reads: true,
    label: ({ store, target }) => (isSystemCanvas(target) ? target : canvasOf(store, target).name),
    run({ store, records, edits, target }) {
      if (isSystemCanvas(target))
        return { canvas: { id: target, name: target, kind: target, editable: false } }
      const { name, nodes } = canvasOf(store, target)
      const change = edits.find('canvas', target)
      const cards = nodes.map((node) => {
        const { id, type, x, y, width, height } = node
        const changed = change?.edit.active && changedCard(change, node)
        return {
          id,
          kind: type,
          name: records.objectName(id),
          x,
          y,
          width,
          height,
          ...(changed && { changed }),
        }
      })
      return { canvas: { id: target, name, cards } }
    },
  },
  'canvases.create': {
    target: 'none',
    managePermission: 'canvases.manage',
    label: ({ args }) => nameOf(args.name),
    run(request) {
      const { store, args, managed } = request
      const { id, name } = store.canvases.save(canvasSchema.parse({ name: args.name }))
      if (managed) manage(request, 'canvases.create', id)
      return (request.made = { id, name })
    },
  },
  'canvases.rename': {
    target: 'canvas',
    requires: ['canvases.take'],
    run({ store, edits, session, target, args }) {
      const canvas = canvasOf(store, target)
      const change = edits.held(session, 'canvas', target)
      const name = nameOf(args.name)
      if (change.rename && change.rename.after !== canvas.name) throw conflict('rename')
      change.rename = { before: change.rename?.before ?? canvas.name, after: name }
      edited(change)
      store.canvases.save({ ...canvas, name })
      return { id: target, name }
    },
  },
  'canvases.take': {
    target: 'canvas',
    run({ store, edits, session, target }) {
      edits.start(session, 'canvas', target, true, canvasOf(store, target).nodes)
      return { id: target }
    },
  },
  'canvases.layout': {
    target: 'canvas',
    requires: ['canvases.take'],
    heldCovers: true,
    async run({ store, records, edits, targets, session, target, args, current, allow }) {
      const change = edits.held(session, 'canvas', target)
      const before = nodeMap(canvasOf(store, target).nodes)
      const { nodes: patches } = layoutSchema.parse({ nodes: args.cards })
      const approve = async () => {
        const resizing = new Map<string, boolean>()
        for (const { id, width, height } of patches) {
          const { type } = own(change, before.get(id))
          if (type !== 'terminal' || (width === undefined && height === undefined)) continue
          const window = targets.names(id)
          if (!window) throw missing()
          if (records.takeover({ terminalId: id })) throw conflict('held')
          resizing.set(id, await allow('terminals.resize', id, windowLabel(window), window))
        }
        return resizing
      }
      const verify = (
        now: ReturnType<OperationRequest['current']>,
        resizing: Map<string, boolean>,
      ) => {
        for (const [id, once] of resizing) {
          const policy = records.decision(now, 'terminals.resize', id)
          if (!store.directory.find(id) || policy === 'deny' || (policy === 'ask' && !once))
            throw new Refused('automation-forbidden')
        }
      }
      const record = (previous: Map<string, CanvasNode>, updated: Map<string, CanvasNode>) => {
        for (const { id } of patches) {
          const from = previous.get(id),
            to = updated.get(id)!
          change.after.set(id, to)
          if (
            to.type === 'terminal' &&
            from?.type === 'terminal' &&
            (to.width !== from.width || to.height !== from.height)
          )
            change.resized.set(id, { before: change.resized.get(id)?.before ?? from, after: to })
        }
      }
      const resizing = await approve()
      if (!change.edit.active) throw new Refused('automation-not-taken')
      // An earlier window's grant can change while a later one waits for approval.
      verify(current(), resizing)
      const previous = nodeMap(canvasOf(store, target).nodes)
      for (const { id } of patches) own(change, previous.get(id))
      store.canvases.applyLayout(target, patches)
      record(previous, nodeMap(canvasOf(store, target).nodes))
      edited(change)
      return { id: target, affected: patches.map(({ id }) => id) }
    },
  },
  'canvases.add': {
    target: 'canvas',
    requires: ['canvases.take'],
    asset(request) {
      const id = cardId(request)
      return isId('asset', id) ? id : undefined
    },
    label(request) {
      cardId(request)
      return canvasOf(request.store, request.target).name
    },
    check(request) {
      const { store, edits, session, target } = request
      edits.held(session, 'canvas', target)
      const id = cardId(request)
      if (store.canvases.get(target)?.nodes.some((node) => node.id === id))
        throw conflict('duplicate')
    },
    run(request) {
      const { store, edits, session, target, args } = request
      const canvas = canvasOf(store, target)
      const position = { x: args.x ?? 80, y: args.y ?? belowCards(canvas) }
      const card = newCard(request, cardId(request))
      const { nodes } = store.canvases.save(
        canvasSchema.parse({ ...canvas, nodes: [...canvas.nodes, { ...card, ...position }] }),
      )
      edited(edits.held(session, 'canvas', target), nodes.at(-1))
      return { id: target, affected: [card.id] }
    },
  },
  'canvases.remove': {
    target: 'canvas',
    requires: ['canvases.take'],
    label(request) {
      cardId(request)
      return canvasOf(request.store, request.target).name
    },
    run(request) {
      const { store, edits, session, target } = request
      const canvas = canvasOf(store, target)
      const change = edits.held(session, 'canvas', target)
      const id = cardId(request)
      const node = own(
        change,
        canvas.nodes.find((item) => item.id === id),
      )
      store.canvases.save({ ...canvas, nodes: canvas.nodes.filter((item) => item !== node) })
      change.after.delete(id)
      edited(change)
      return { id: target, affected: [id] }
    },
  },
  'canvases.release': ending('canvas', 'release'),
  'canvases.undo': ending('canvas', 'undo'),
} satisfies Partial<Record<Operation, OperationSpec>>
