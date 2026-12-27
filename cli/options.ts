import { InvalidArgumentError, Option, type Command } from '@commander-js/extra-typings'
import { parseId } from '../shared/ids.ts'
import { automationSession, notSessionId, sessionVariable } from './automation.ts'
import { UsageError } from './errors.ts'

const runtimeOption = () =>
  new Option('--origin-runtime <kind>', 'originating runtime in nested terminals').choices([
    'hc',
    'herdr',
  ])

/** For a command that uses the terminal it runs in, which it may be told instead. */
export const fromTerminal = <A extends unknown[]>(command: Command<A>) =>
  command
    .option('--terminal <id>', 'terminal to use instead of the one this runs in')
    .addOption(runtimeOption())

const sessionFlag = ['--session <id>', 'Automation session ID'] as const
export const routed = <A extends unknown[]>(command: Command<A>) =>
  command.addOption(runtimeOption()).option(...sessionFlag)
/** Both: the terminal says where it comes from, the session what it may do. */
export const routedFromTerminal = <A extends unknown[]>(command: Command<A>) =>
  fromTerminal(command).option(...sessionFlag)

export function requiredSession(value?: string) {
  const named = automationSession(value)
  if (!named) throw new UsageError(`use --session ID or set ${sessionVariable}`)
  const session = parseId('session', named.value)
  if (!session) throw new UsageError(notSessionId(named.from))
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
