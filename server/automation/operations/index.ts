import type { Operation } from '../../../shared/operations.ts'
import { canvases } from './canvases.ts'
import { inspect } from './inspect.ts'
import { notes } from './notes.ts'
import type { OperationSpec } from './spec.ts'

/** The operations described so far; WorkspaceAutomation runs the others itself. */
export const specs: Partial<Record<Operation, OperationSpec>> = {
  ...inspect,
  ...notes,
  ...canvases,
}
