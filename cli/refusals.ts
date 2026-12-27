// Why Canvas would not serve a command from here, in this CLI's own words: what the connection may
// do, and which terminal the command uses. Every command says the same thing for the same reason.
import type { OriginRefusal } from '../shared/doctor.ts'
import { CanvasError } from './errors.ts'
import { json, word, type TerminalIdentity } from './terminal.ts'

const settings: Record<string, string> = {
  'cli-file-preview':
    'File preview is off for this connection. The user can turn it on in Edit connection › CLI.',
  'cli-web-preview':
    'Web preview is off for this connection. The user can turn it on in Edit connection › CLI.',
  'cli-assets':
    'Assets are off for this connection. The user can turn them on in Edit connection › CLI.',
  'cli-assets-scope':
    "That Asset is not one of this connection's. The user can allow all Assets in Edit connection › CLI.",
  'cli-automation':
    'Automation is off for this connection. The user can turn it on in Edit connection › CLI.',
}

const origins: Record<
  OriginRefusal | 'not-attached',
  (identity: TerminalIdentity | undefined, reply: Record<string, unknown>) => string
> = {
  'connection-offline': () =>
    '`canvas connect` is not running on this machine. Start it, keep it running and retry.',
  'runtime-not-found': () => 'No runtime that is running here is added to this connection.',
  'runtime-offline': (identity) =>
    `${
      identity && 'runtime' in identity ? runtimeNames[identity.runtime] : 'The runtime'
    } is offline, so its terminals cannot be checked.`,
  'pane-not-found': (identity) =>
    `Canvas has no terminal for ${
      identity && 'pane' in identity && identity.pane
        ? `pane \`${word(identity.pane)}\``
        : 'this pane'
    }. It may have closed, or its runtime is not added to this connection.`,
  'terminal-not-found': (identity, { connection }) =>
    `No open terminal on ${json(String(connection))} has the ID ${
      identity && 'terminalId' in identity ? `\`${identity.terminalId}\`` : 'given'
    }. Copy the ID from the menu of a terminal on this machine.`,
  'not-attached': (_identity, { terminal }) =>
    `${typeof terminal === 'string' ? json(terminal) : 'This terminal'} is not in use in any browser. Ask the user to open it in Canvas and click in it.`,
}

export const runtimeNames = { hc: 'Core', herdr: 'herdr' }

/** What a refusal every command can meet means; undefined for a reason of the command's own. */
export function refusalMessage(
  identity: TerminalIdentity | undefined,
  reply: Record<string, unknown>,
): string | undefined {
  const reason = String(reply.reason)
  if (Object.hasOwn(settings, reason)) return settings[reason]
  if (Object.hasOwn(origins, reason))
    return origins[reason as keyof typeof origins](identity, reply)
}

export function commandRefusal(
  identity: TerminalIdentity | undefined,
  reply: Record<string, unknown>,
): CanvasError | undefined {
  const message = refusalMessage(identity, reply)
  return message ? new CanvasError(message) : undefined
}
