// `canvas automation`: start a session, then read and drive other terminals through Canvas, by
// the names Core gives the same operations. Canvas decides every request: a person may be asked.
import { readFileSync, statSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { CanvasError } from './errors.ts'
import {
  commandHeader,
  Lines,
  machineIdentity,
  REQUEST_LINE_BYTES,
  json,
  requestLine,
  send,
  sendFile,
  terminalIdentity,
  word,
  type OriginOptions,
  type TerminalIdentity,
} from './terminal.ts'
import { commandConnection } from './connect.ts'
import { commandRefusal } from './refusals.ts'
import { printRows, type Row } from './rows.ts'
import type { SessionStatus, SessionTerminal } from '../shared/doctor.ts'
import type { Operation } from '../shared/operations.ts'

type AutomationAction =
  | 'start'
  | 'end'
  | 'status'
  | 'ls'
  | 'read'
  | 'wait'
  | 'take'
  | 'release'
  | 'send'
  | 'keys'
  | 'interrupt'

const conflicts: Record<string, string> = {
  card: 'card changed during this edit. Skip it or coordinate a new canvas takeover',
  duplicate: 'this object is already on the canvas. Move its card with canvases layout',
  todo: 'line is not a task. Use notes read and select a one-based task line',
  'no-match': 'text not found. Use notes read to check the exact text',
  ambiguous: 'text matches more than once. Include enough context to match exactly once',
  undo: 'no change is available to undo for this session and object',
  rename: 'canvas name changed during this edit. Coordinate before renaming it',
  held: 'a terminal under automation control cannot be resized; release it first',
}
const reasons: Record<string, string> = {
  'automation-conflict': 'object changed; read its current version before retrying',
  'automation-origin': 'the originating terminal is protected',
  'automation-no-session':
    'no such automation session on this connection; canvas automation start begins one',
  'automation-forbidden': 'the current preset or permission rules prohibit this action',
  'automation-denied': 'a person denied this in Canvas',
  'automation-timeout': 'nobody answered in Canvas in time',
  'automation-exclusive':
    'ask the user to end Human only or restore the maximized or picture-in-picture card before retrying',
  'automation-same-connection':
    'both terminals are on the same connection. Read the file directly.',
  'automation-disabled':
    'automation is off for one of these connections (Canvas: Edit connection › CLI › Automation)',
  'automation-invalid-file': 'the inbox cannot accept this file name or size',
  'automation-no-controller': 'run this command in a terminal currently under automation control',
  'automation-transfer-failed': 'file transfer interrupted or refused by the receiving machine',
  'automation-receiver-offline':
    'the receiving machine is not running canvas connect; start it there and retry',
  'automation-not-taken': 'take this terminal over first (canvas automation terminals take)',
  'automation-offline': 'that runtime is offline',
  'automation-target-not-found':
    'terminal not found. Run canvas automation terminals ls for current IDs and access levels',
  'automation-terminal-not-found': 'that terminal is gone',
  'automation-terminal-finished': 'that terminal has finished',
  'automation-terminal-blocked': 'the program is blocked; use --force to type anyway',
  'automation-terminal-status-mismatch': 'the program is not in the expected state',
  'automation-terminal-unavailable': 'that terminal cannot do this now',
  'automation-invalid': 'invalid automation request; update the Canvas CLI and server together',
  'automation-failed': 'Canvas could not complete this request',
  'automation-unauthorized': 'it may no longer read this terminal; its rights changed in Canvas',
}
/** Why a session no longer holds a terminal it was typing into, as Canvas records it. */
const releases: Record<string, string> = {
  revoked: 'a person took this terminal back in Canvas',
  release: 'this session released this terminal',
  idle: 'the takeover of this terminal was idle too long',
  closed: 'this terminal closed',
  ended: 'this automation session has ended',
  lost: 'Canvas lost its connection to this terminal',
  rights: 'its rights to type here changed in Canvas',
}
/** Why a session ended, as Canvas records it. */
const endings: Record<string, string> = {
  end: 'it was ended',
  revoked: 'a person ended it in Canvas',
  disabled: 'automation is off for its connection',
  connection: 'its connection was removed',
  changed: 'its connection changed',
  runtime: 'its runtime was removed',
  'runtime-changed': 'its runtime changed',
  terminal: 'its terminal closed',
  idle: 'it was idle too long',
  lost: 'Canvas lost its connection to the terminals',
}

export interface AutomationRequest {
  action: AutomationAction | 'workspace' | 'upload'
  operation?: Operation
  args?: Record<string, unknown>
  session?: string
  name?: string
  target?: string
  lines?: number
  timeout?: number
  output?: string
  quiet?: number
  text?: string
  keys?: string[]
  wait?: boolean
  force?: boolean
}

/** The variable, in the environment or a .env file, that names the session a command uses. */
export const sessionVariable = 'CANVAS_AUTOMATION_SESSION'

/**
 * The session a command names, and where it was named: `--session`, else the environment's
 * CANVAS_AUTOMATION_SESSION, else the nearest .env from `cwd` up that sets it, as an agent may keep
 * it between commands that each start in a new shell.
 */
export function automationSession(
  flag: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): { value: string; from: string } | undefined {
  if (flag !== undefined) return { value: flag, from: '--session' }
  const set = env[sessionVariable]
  if (set) return { value: set, from: sessionVariable }
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const file = path.join(dir, '.env')
    const value = envFileValue(file, sessionVariable)
    if (value) return { value, from: `${sessionVariable} in ${file}` }
    if (path.dirname(dir) === dir) return undefined
  }
}
/** Why a value given as a session's ID cannot be one. */
export const notSessionId = (from: string) =>
  `${word(from)} is not a session ID from canvas automation start`

/** One variable of a dotenv file: `KEY=value`, `export KEY=value`, quoted or with a # comment. */
export function envFileValue(file: string, key: string): string | undefined {
  let text: string
  try {
    // A .env is a few lines; anything else by that name is not one to read.
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) return undefined
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  let found: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (match?.[1] !== key) continue
    const raw = match[2]!
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : undefined
    const end = quote ? raw.indexOf(quote, 1) : -1
    found = quote && end > 0 ? raw.slice(1, end) : raw.replace(/\s+#.*$/, '').trim()
  }
  return found || undefined
}

/** What a refused workspace command says where terminals have other words for the same reason. */
function workspaceRefusal(
  reply: Record<string, unknown>,
  operation: Operation | undefined,
): string | undefined {
  const group = operation?.split('.')[0]
  switch (reply.reason) {
    case 'automation-conflict':
      if (typeof reply.detail === 'string' && Object.hasOwn(conflicts, reply.detail))
        return conflicts[reply.detail]
      if (group === 'recording' || group === 'dashcam' || group === 'live')
        return 'stream or recording conflict. Check canvas automation recording status ID'
      return
    case 'automation-target-not-found':
      return 'workspace object not found; check its ID and scope'
    case 'automation-taken':
      return 'another automation session is editing this object'
    case 'automation-not-taken':
      if (operation === 'notes.create' || group === 'canvases')
        return 'take control first with canvas automation canvases take ID'
      if (group === 'notes') return 'take control first with canvas automation notes take ID'
      return
    case 'automation-unavailable':
      if (operation === 'live.start')
        return 'live destination unavailable or unauthorized. Check canvas automation live servers'
      return
    case 'automation-invalid':
      return `invalid parameters for ${operation?.replace('.', ' ')}`
  }
}

/** Why Canvas refused, in this CLI's own words. */
export function refusalText(reply: Record<string, unknown>): string {
  const because = typeof reply.because === 'string' ? reply.because : ''
  switch (reply.reason) {
    case 'automation-session-ended':
      return `this automation session has ended${endings[because] ? `: ${endings[because]}` : ''}`
    case 'automation-taken':
      return typeof reply.by === 'string'
        ? `taken over by ${json(reply.by)}`
        : 'another automation session has taken this terminal over'
    case 'automation-released':
      return releases[because] || 'this session no longer holds this terminal'
    default:
      return (
        (typeof reply.reason === 'string' && reasons[reply.reason]) ||
        'Canvas rejected this request'
      )
  }
}

function rejection(
  identity: TerminalIdentity | undefined,
  reply: Record<string, unknown>,
  request: AutomationRequest,
): CanvasError {
  const refused = commandRefusal(identity, reply)
  if (refused) return refused
  if (reply.reason === 'automation-limit') return new CanvasError(limitMessage(reply))
  if (request.action === 'workspace') {
    const text = workspaceRefusal(reply, request.operation)
    if (text) return new CanvasError(text)
  }
  const text = refusalText(reply)
  // Input the runtime was given may have been typed before it stopped: say so, so that a retry
  // knows; input stopped before it went says nothing was typed.
  if (reply.sent === true) return new CanvasError(`sent, then interrupted: ${text}`)
  const typed = ['send', 'keys', 'interrupt'].includes(request.action)
  return new CanvasError(
    reply.reason === 'automation-released' && typed ? `${text}; nothing was typed` : text,
  )
}

/** Sends one request and returns its answer; a person may be asked first, and that is waited for. */
export async function automationRequest(
  request: AutomationRequest,
  origin: OriginOptions = {},
): Promise<Record<string, unknown>> {
  // Like Assets, a session may be started and used outside any pane, for the connection alone.
  const identity = await machineIdentity(origin)
  const header = commandHeader(identity, 'automation', request)
  // What a send types travels in its one request line, escaped as JSON.
  const size = requestLine(header).length
  if (size > REQUEST_LINE_BYTES)
    throw new CanvasError(
      `this request is ${size} bytes and Canvas reads at most ${REQUEST_LINE_BYTES}; send the text in parts`,
    )
  const socket = await commandConnection()
  try {
    const lines = new Lines(socket, 16 * 1024 * 1024)
    await send(socket, header)
    // A wait lasts as long as it was asked to, and a prompt as long as Canvas gives people.
    for (;;) {
      const reply = await lines.next(7 * 24 * 3600_000)
      if (reply.state === 'asking') {
        if (process.stderr.isTTY)
          process.stderr.write('canvas: waiting for a person to answer in Canvas…\n')
        continue
      }
      if (reply.ok === true) return reply
      throw rejection(identity, reply, request)
    }
  } finally {
    socket.destroy()
  }
}

interface TerminalSummary {
  id: string
  name: string
  path: string
  offline?: boolean
}
function terminalName(terminal: TerminalSummary) {
  return `${json(terminal.path)} ${word(terminal.id)}${terminal.offline ? ' (offline)' : ''}`
}

/** A start refused at the connection's limit: which sessions run, and how one ends. */
function limitMessage(reply: Record<string, unknown>) {
  const sessions = Array.isArray(reply.sessions)
    ? (reply.sessions as Array<Record<string, unknown>>)
    : []
  return [
    `this connection already runs ${word(reply.limit)} automation sessions, its limit in Canvas; end one first, with canvas automation end --session ID for those started here, or in Canvas:`,
    ...sessions.map((item) =>
      [
        `  ${item.id ? word(item.id) : '(another terminal’s)'}`,
        json(String(item.name)),
        ...(item.origin ? [`started in ${terminalName(item.origin as TerminalSummary)}`] : []),
      ].join(' '),
    ),
  ].join('\n')
}

/** A session and all it may do, as `automation status` and `doctor` print it. */
export function sessionRows(session: SessionStatus, from?: string): Row[] {
  const row = (type: string, { id, path, offline }: SessionTerminal): Row => [
    type,
    id,
    json(path) + (offline ? ', offline' : ''),
  ]
  return [
    [
      'session',
      session.id,
      `${json(session.name)}, ${session.preset}${from ? `, from ${word(from)}` : ''}`,
    ],
    ...(session.origin ? [row('started in', session.origin)] : []),
    ...session.takeovers.map((terminal) => row('holds', terminal)),
    ...session.grants.map((grant) => row(`may ${grant.access}`, grant)),
    ...session.rules.map((rule): Row => [rule.decision, rule.scope, rule.operation]),
    ...session.edits.map((edit): Row => [
      edit.active ? 'editing' : 'edited',
      edit.id,
      json(edit.name),
    ]),
  ]
}

/**
 * What a command prints: JSON for programs (or with --json), plain lines for a person. Names come
 * from other terminals and their programs, so none reaches this terminal unescaped.
 */
export function printResult(
  action: AutomationRequest['action'],
  reply: Record<string, unknown>,
  asJson: boolean,
) {
  const { ok: _ok, ...result } = reply
  const out = (text: string) => process.stdout.write(text.endsWith('\n') ? text : text + '\n')
  if (action === 'start') return out(word(reply.session))
  // A screen is what `hc read` prints: text the runtime has already stripped of controls.
  if (action === 'read') return out(String(reply.text ?? ''))
  if (action === 'end' || action === 'take') return
  if (asJson || action === 'workspace') return out(json(result))
  const name = (value: unknown) => json(String(value))
  if (action === 'release') return reply.released ? undefined : out('not taken over')
  if (action === 'ls') {
    const terminals = (reply.terminals as Array<Record<string, unknown>>) ?? []
    return out(
      terminals
        .map((item) =>
          [
            // What a person reads in Canvas, the id an agent can name it by, and where it lives:
            // its space, the title its program reports, and the agent that runs there.
            name(item.path),
            item.id ? word(item.id) : '',
            item.space ? `space ${name(item.space)}` : '',
            item.title ? `title ${name(item.title)}` : '',
            item.agent ? `agent ${name(item.agent)}` : '',
            item.offline ? 'offline' : word(item.status),
            `access ${word(item.access)}`,
            item.taken === true
              ? 'taken by this session'
              : item.taken
                ? `taken by ${name(item.taken)}`
                : '',
            item.origin ? 'protected session origin' : item.exclusive ? 'kept by a person' : '',
          ]
            .filter(Boolean)
            .join('\t'),
        )
        .join('\n'),
    )
  }
  if (action === 'status') return printRows(sessionRows(reply.session as SessionStatus))
  if (action === 'send') {
    const wait = result.wait as Record<string, unknown> | undefined
    return out(['sent', ...(wait ? [outcome(wait)] : [])].join(' · '))
  }
  if (action === 'wait') return out(outcome(result))
  if (action === 'interrupt') return out(`${word(result.key)} · ${word(result.outcome)}`)
}

/**
 * What a wait ended on, said as what happened: a status the program reported, an exit, a match, a
 * quiet screen, or the deadline. `ended` in the JSON means the wait ended, not the program.
 */
function outcome(wait: Record<string, unknown>) {
  const status = wait.status === undefined || wait.status === null ? '' : ` ${word(wait.status)}`
  const code =
    wait.exit_code === undefined || wait.exit_code === null ? '' : ` ${word(wait.exit_code)}`
  switch (wait.reason) {
    case 'status':
      return `status${status}`
    case 'exit':
      return `exited${code}`
    case 'output':
      return 'output matched'
    case 'quiet':
      return 'quiet'
    case 'timeout':
      return 'timed out'
    default:
      return word(wait.reason ?? 'done')
  }
}

/** Sending from a held pane needs no session id. Its controller is the only destination. */
export async function upload(
  paths: string[],
  options: OriginOptions & { json?: boolean },
  to?: { target: string; session: string },
) {
  const identity = to ? await machineIdentity(options) : await terminalIdentity(options)
  if (paths.length > 64) throw new CanvasError('send up to 64 files at a time')
  const files = await Promise.all(
    paths.map(async (source) => {
      const target = await realpath(source).catch(() => {
        throw new CanvasError(`cannot read ${json(source)}`)
      })
      const info = await lstat(target).catch(() => undefined)
      if (!info) throw new CanvasError(`cannot read ${json(source)}`)
      if (!info.isFile()) throw new CanvasError(`expected a regular file: ${json(source)}`)
      return { path: target, label: source, name: path.basename(source), size: info.size }
    }),
  )
  const request = {
    action: 'upload' as const,
    ...to,
    files: files.map(({ name, size }) => ({ name, size })),
  }
  const socket = await commandConnection()
  const received: string[] = []
  try {
    const lines = new Lines(socket)
    const answer = async () => {
      const reply = await lines.next(10 * 60_000)
      if (reply.ok !== true) throw rejection(identity, reply, request)
      return reply
    }
    await send(socket, commandHeader(identity, 'automation', request))
    await answer()
    for (const file of files) {
      await sendFile(socket, file, { lines, read: answer })
      const reply = await answer()
      if (typeof reply.path !== 'string') throw new CanvasError('missing inbox path')
      received.push(reply.path)
      if (!options.json) process.stdout.write(word(reply.path) + '\n')
    }
  } finally {
    if (options.json && received.length) process.stdout.write(json({ paths: received }) + '\n')
    socket.destroy()
  }
}
