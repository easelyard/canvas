import { InvalidArgumentError, Option, type Command } from '@commander-js/extra-typings'
import { parseId } from '../shared/ids.ts'
import { automationSession, sessionVariable } from './automation.ts'
import { UsageError } from './terminal.ts'

export const runtimeOption = () =>
  new Option('--origin-runtime <kind>', 'originating runtime in nested terminals').choices([
    'hc',
    'herdr',
  ])

export function routed<A extends unknown[]>(command: Command<A>) {
  return command.addOption(runtimeOption()).option('--session <id>', 'Automation session ID')
}

export function requiredSession(value?: string) {
  const named = automationSession(value)
  if (!named)
    throw new UsageError(
      `use --session ID or set ${sessionVariable} (canvas automation start prints the ID)`,
    )
  const session = parseId('session', named.value)
  if (!session)
    throw new UsageError(`${named.from} is not a session ID from canvas automation start`)
  return session
}

export function number(value: string) {
  if (!value.trim() || !Number.isFinite(Number(value)))
    throw new InvalidArgumentError('Expected a number.')
  return Number(value)
}

export function positive(value: string) {
  const n = number(value)
  if (n <= 0) throw new InvalidArgumentError('Expected a positive number.')
  return n
}

export function index(value: string) {
  const n = positive(value)
  if (!Number.isSafeInteger(n)) throw new InvalidArgumentError('Expected a positive integer.')
  return n
}

export function nonnegative(value: string) {
  const n = number(value)
  if (n < 0) throw new InvalidArgumentError('Expected a nonnegative number.')
  return n
}

export function count(value: string) {
  const n = nonnegative(value)
  if (!Number.isSafeInteger(n)) throw new InvalidArgumentError('Expected a nonnegative integer.')
  return n
}
