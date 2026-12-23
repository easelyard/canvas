// What a session may learn of the workspace: its connections, and where people are.
import { z } from 'zod'
import type { DeviceView } from '../../../shared/presence.ts'
import type { Operation } from '../../../shared/operations.ts'
import type { Connection } from '../../model.ts'
import { missing, Refused } from '../refused.ts'
import { assetOf, type OperationRequest, type OperationSpec } from './spec.ts'

/** A view, or only that there is one when the session may not see what it shows. */
function visible(request: OperationRequest, view: DeviceView) {
  const { records, session } = request
  const { canvas, card } = view
  const restricted = { restricted: true }
  if (records.decision(session, 'canvases.show', canvas.id) === 'deny') return restricted
  if (!card) return view
  if (card.kind !== 'asset')
    return records.decision(session, `${card.kind}s.read`, card.id) === 'deny' ? restricted : view
  try {
    assetOf(request, card.id)
    return view
  } catch (error) {
    if (error instanceof Refused) return restricted
    throw error
  }
}

/** Every device with its recent views, in their order: none may pass for the latest. */
const devices = (request: OperationRequest) =>
  request.store.presence.list().map(({ id, name, recent }) => ({
    id,
    name,
    recent: recent.map((view) => visible(request, view)),
  }))
const historyEnabled = ({ store }: OperationRequest) => store.settings().devices.historyHours > 0

export const inspect = {
  topology: {
    target: 'none',
    async run({ store, targets, current }) {
      const listings = await targets.listings()
      current()
      return {
        connections: store.list<Connection>('connection').map(({ id, name }) => ({
          id,
          name,
          runtimes: listings
            .filter(({ runtime }) => runtime.connectionId === id)
            .map(({ snapshot: { id, name, runtime, status, spaces } }) => ({
              id,
              name,
              runtime,
              status,
              spaces: spaces.map(({ name, terminals }) => ({
                name,
                terminals: terminals.map(({ id, name, status }) => ({ id, name, status })),
              })),
            })),
        })),
      }
    },
  },
  presence: {
    target: 'none',
    run: (request) => ({
      devices: request.store.presence
        .list()
        .filter(({ views }) => views.length)
        .map(({ id, name, views }) => ({
          id,
          name,
          views: views.map((view) => visible(request, view)),
        })),
    }),
  },
  'devices.ls': {
    target: 'none',
    permission: 'devices.history',
    run: (request) => ({ historyEnabled: historyEnabled(request), devices: devices(request) }),
  },
  'devices.show': {
    target: 'device',
    permission: 'devices.history',
    run(request) {
      const device = devices(request).find(({ id }) => id === request.target)
      if (!device) throw missing()
      return { historyEnabled: historyEnabled(request), device }
    },
  },
  'devices.history': {
    target: 'device',
    run(request) {
      const { store, target, args } = request
      const history = store.presence.history(
        target,
        z.number().int().positive().optional().parse(args.before),
        z.number().int().min(1).max(200).optional().parse(args.limit),
      )
      return {
        historyEnabled: historyEnabled(request),
        ...history,
        items: history.items.map((view) => visible(request, view)),
      }
    },
  },
} satisfies Partial<Record<Operation, OperationSpec>>
