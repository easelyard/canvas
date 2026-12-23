import {
  operations,
  permissions,
  type Operation,
  type Permission,
} from '../../../shared/operations.ts'
import { canvases } from './canvases.ts'
import { inspect } from './inspect.ts'
import { notes } from './notes.ts'
import type { OperationSpec } from './spec.ts'
import { terminals } from './terminals.ts'

export const specs: Record<Operation, OperationSpec> = {
  capabilities: {
    target: 'none',
    unlogged: true,
    run({ records, session }) {
      const decision = (permission: Permission) => records.decision(session, permission, '')
      return {
        preset: session.preset,
        permissions: permissions
          .filter((name) => !operations.includes(name as Operation))
          .map((name) => ({ name, decision: decision(name) })),
        operations: operations.map((name) => ({
          name,
          decision: decision(specs[name].permission ?? name),
          requires: specs[name].requires,
        })),
        rules: records.rules(session.id),
      }
    },
  },
  ...inspect,
  ...notes,
  ...canvases,
  ...terminals,
}
