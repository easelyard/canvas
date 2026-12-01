// `canvas automation`: start a session, then read and drive other terminals through Canvas, by
// the names Core gives the same operations. Canvas decides every request: a person may be asked.
import {
  CanvasError,
  connectBridge,
  Lines,
  machineBridge,
  routingError,
  send,
  settingRefusal,
  type Runtime,
} from './terminal.ts'

export const automationActions = [
  'start',
  'end',
  'status',
  'ls',
  'read',
  'wait',
  'take',
  'release',
  'send',
  'keys',
  'interrupt',
] as const
export type AutomationAction = (typeof automationActions)[number]

const messages = {
  timeout: 'Canvas did not answer in time',
  closed: 'Canvas connection closed',
  invalid: 'invalid Canvas response',
  tooLarge: 'Canvas response is too large',
}
const reasons: Record<string, string> = {
  'automation-no-session':
    'no automation session here; run canvas automation start, or pass --session',
  'automation-denied': 'denied in Canvas',
  'automation-exclusive': 'a person keeps this terminal in Canvas; it cannot be taken over',
  'automation-not-taken': 'take this terminal over first (canvas automation take)',
  'automation-offline': 'that connection is offline',
  'automation-target-not-found': 'no such terminal; canvas automation ls lists them',
  'automation-target-ambiguous':
    'more than one terminal has that name; use the ids canvas automation ls --json shows',
  'automation-terminal-not-found': 'that terminal is gone',
  'automation-terminal-finished': 'that terminal has finished',
  'automation-terminal-blocked': 'the program is blocked; use --force to type anyway',
  'automation-terminal-status-mismatch': 'the program is not in the expected state',
  'automation-terminal-unavailable': 'that terminal cannot do this now',
  'automation-invalid': 'invalid automation request; update the Canvas CLI and server together',
  'automation-unavailable': 'automation is not enabled on this Canvas server',
  'automation-failed': 'Canvas could not complete this request',
}
/** A name another session gave itself, with nothing that could steer this terminal. */
const shown = (value: unknown) =>
  JSON.stringify(String(value)).replace(
    /[\u007f-￿]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )

export interface AutomationRequest {
  action: AutomationAction
  session?: string
  name?: string
  target?: string
  lines?: number
  timeout?: number
  output?: string
  text?: string
  keys?: string[]
  wait?: boolean
  force?: boolean
}

/** Sends one request and returns its answer; a person may be asked first, and that is waited for. */
export async function automationRequest(
  request: AutomationRequest,
  runtime?: Runtime,
): Promise<Record<string, unknown>> {
  // Like Assets, a session may be started and used outside any pane, for the connection alone.
  const { identity, bridge } = await machineBridge(runtime)
  if (!bridge)
    throw routingError(
      identity,
      identity.pane
        ? 'no Canvas bridge for this herdr socket'
        : 'no Canvas connection serves this machine',
    )
  const socket = await connectBridge(bridge)
  try {
    const lines = new Lines(socket, 16 * 1024 * 1024)
    await send(socket, {
      version: 1,
      secret: bridge.secret,
      nativeSocket: identity.nativeSocket,
      paneId: identity.pane,
      kind: 'automation',
      ...request,
    })
    // A wait lasts as long as it was asked to, and a prompt as long as Canvas gives people.
    for (;;) {
      const reply = await lines.next(7 * 24 * 3600_000, messages)
      if (reply.state === 'asking') {
        if (process.stderr.isTTY)
          process.stderr.write('canvas: waiting for a person to answer in Canvas…\n')
        continue
      }
      if (reply.ok === true) return reply
      const refused = settingRefusal(reply)
      if (refused) throw refused
      if (reply.reason === 'automation-taken')
        throw new CanvasError(`taken over by ${shown(reply.by)}`)
      if (reply.reason === 'pane-unavailable')
        throw routingError(identity, 'herdr pane is unavailable')
      throw new CanvasError(
        (typeof reply.reason === 'string' && reasons[reply.reason]) ||
          'Canvas rejected this request',
      )
    }
  } finally {
    socket.destroy()
  }
}

/** What a command prints: JSON for programs (or with --json), plain lines for a person. */
export function printResult(
  action: AutomationAction,
  reply: Record<string, unknown>,
  json: boolean,
) {
  const { ok: _ok, ...result } = reply
  const out = (text: string) => process.stdout.write(text.endsWith('\n') ? text : text + '\n')
  if (action === 'start') return out(String(reply.session))
  if (action === 'read') return out(String(reply.text ?? ''))
  if (action === 'end' || action === 'take') return
  if (json) return out(JSON.stringify(result))
  if (action === 'release') return reply.released ? undefined : out('not taken over')
  if (action === 'ls') {
    const windows = (reply.windows as Array<Record<string, unknown>>) ?? []
    return out(
      windows
        .map((item) =>
          [
            item.target,
            item.status,
            item.taken === true
              ? 'taken by this session'
              : item.taken
                ? `taken by ${shown(item.taken)}`
                : '',
            item.exclusive ? 'kept by a person' : '',
          ]
            .filter(Boolean)
            .join('\t'),
        )
        .join('\n'),
    )
  }
  if (action === 'status') {
    const session = reply.session as Record<string, unknown>
    return out(
      [
        `session ${shown(session.name)} ${session.id}`,
        `trust ${session.trust}`,
        ...(session.origin ? [`started in ${session.origin}`] : []),
        ...((session.grants as Array<{ target: string; access: string }>) ?? []).map(
          (grant) => `may ${grant.access} ${grant.target}`,
        ),
        ...((session.takeovers as string[]) ?? []).map((target) => `holds ${target}`),
      ].join('\n'),
    )
  }
  if (action === 'wait' || action === 'send') {
    const wait = (action === 'wait' ? result : result.wait) as Record<string, unknown> | undefined
    if (!wait) return
    return out(
      [wait.ended ? 'ended' : 'still working', wait.reason, wait.status, wait.exit_code]
        .filter((part) => part !== undefined && part !== null && part !== '')
        .join(' · '),
    )
  }
  if (action === 'interrupt') return out(`${result.key} · ${result.outcome}`)
}
