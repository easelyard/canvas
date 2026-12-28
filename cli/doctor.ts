// `canvas doctor`: which terminal, connection and session a command run here uses, what it may do,
// and what to do about anything in the way.
import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { promisify } from 'node:util'
import { buildInfo } from '../server/build-info.ts'
import { parseId } from '../shared/ids.ts'
import type { DoctorReport } from '../shared/doctor.ts'
import type { CliSettings } from '../shared/settings.ts'
import { automationSession, notSessionId, refusalText, sessionRows } from './automation.ts'
import { captureMessage } from './capture.ts'
import { commandConnection } from './connect.ts'
import { CanvasError } from './errors.ts'
import { refusalMessage, runtimeNames } from './refusals.ts'
import { printRows, type Row } from './rows.ts'
import {
  commandHeader,
  identitySources,
  json,
  Lines,
  machineIdentity,
  noTerminal,
  paneIdentity,
  send,
  word,
  type OriginOptions,
  type PaneIdentity,
  type TerminalIdentity,
} from './terminal.ts'

/** The process a pane's runtime started in it; undefined when the runtime does not say. */
async function paneProcess({ runtime, nativeSocket, pane }: PaneIdentity) {
  const timeoutMs = 2_000
  const connect = () => createConnection(nativeSocket)
  if (runtime === 'herdr') {
    const { herdrApiRequest } = await import('../server/herdr/api.ts')
    const reply = await herdrApiRequest(
      async () => connect(),
      'pane.process_info',
      { pane_id: pane },
      { timeoutMs },
    )
    return (reply.process_info as { shell_pid?: number } | undefined)?.shell_pid
  }
  const { CoreRpc } = await import('../server/core/rpc.ts')
  const rpc = await CoreRpc.connect(connect(), { timeoutMs })
  try {
    return (await rpc.call<{ pid?: number }>('terminal.get', { terminal: pane }, { timeoutMs })).pid
  } finally {
    rpc.close()
  }
}

/**
 * Whether this command descends from the pane its environment names. A program shared by several
 * terminals passes one pane's variables to commands of all of them. Undefined when the runtime or
 * this machine cannot say.
 */
async function startedIn(pane: PaneIdentity): Promise<boolean | undefined> {
  try {
    const shell = await paneProcess(pane)
    const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'pid=', '-o', 'ppid='])
    const parents = new Map(
      stdout
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/u).map(Number) as [number, number]),
    )
    if (shell === undefined || !parents.has(shell)) return
    for (let pid: number | undefined = process.pid; pid; pid = parents.get(pid))
      if (pid === shell) return true
    return false
  } catch {
    return
  }
}

async function ask(identity: TerminalIdentity | undefined, fields: object): Promise<DoctorReport> {
  const socket = await commandConnection()
  try {
    const lines = new Lines(socket, 1024 * 1024)
    await send(socket, commandHeader(identity, 'doctor', fields))
    const reply = await lines.next(60_000)
    if (reply.ok !== true) throw new CanvasError('Canvas rejected this request')
    const { ok: _ok, ...report } = reply
    return report as unknown as DoctorReport
  } finally {
    socket.destroy()
  }
}

const messageOf = (error: unknown) => {
  if (error instanceof CanvasError) return error.message
  throw error
}

/** What other commands print after `canvas:` as a sentence of its own; herdr keeps its name. */
const sentence = (text: string) =>
  (text.startsWith('herdr ') ? text : text[0]!.toUpperCase() + text.slice(1)) +
  (text.endsWith('.') ? '' : '.')

function captureState(report: DoctorReport) {
  const { capture, terminal } = report
  if (!capture) return terminal ? 'available' : 'unknown'
  switch (capture.reason) {
    case 'capture-already-active':
      return `in use by ${json(String(capture.title))}`
    case 'not-attached':
      return 'not in use in any browser'
    case 'cli-web-preview':
      return 'off for this connection'
    default:
      return 'unavailable'
  }
}

const allowedList = ({ filePreview, webPreview, assets, automation }: CliSettings) =>
  [
    filePreview && 'file preview',
    webPreview && 'web preview',
    assets !== 'none' && `Assets (${assets === 'all' ? 'all' : 'this connection'})`,
    automation && 'automation',
  ]
    .filter(Boolean)
    .join(', ') || 'nothing'

interface Diagnosis {
  rows: Row[]
  problems: string[]
  failed: boolean
  /** A problem that makes the command's target unusable. */
  fail(message: string): void
  /** A problem that is worth saying without failing. */
  note(message: string): void
}

interface Examined {
  identity?: TerminalIdentity
  pane?: PaneIdentity
  inPane?: boolean
  named: ReturnType<typeof automationSession>
  sessionId: ReturnType<typeof parseId>
  report?: DoctorReport
}

async function examine(
  options: OriginOptions & { session?: string; json?: boolean },
  diagnosis: Diagnosis,
): Promise<Examined> {
  let identity: TerminalIdentity | undefined
  try {
    identity = await machineIdentity(options)
    if (!identity || ('pane' in identity && !identity.pane)) diagnosis.note(noTerminal)
  } catch (error) {
    diagnosis.fail(messageOf(error))
  }
  // The pane this runs in, when it is known to: to compare with the terminal that is named.
  const pane =
    identity && 'pane' in identity
      ? identity
      : await paneIdentity(options.originRuntime).catch(() => undefined)
  const inPane = pane?.pane ? await startedIn(pane) : undefined
  const named = automationSession(options.session)
  const sessionId = named && parseId('session', named.value)
  let report: DoctorReport | undefined
  try {
    report = await ask(identity, {
      ...(sessionId ? { session: sessionId } : {}),
      ...(pane && inPane ? { pane: { paneId: pane.pane, nativeSocket: pane.nativeSocket } } : {}),
    })
  } catch (error) {
    diagnosis.problems.length = 0
    diagnosis.fail(messageOf(error))
  }
  return { identity, pane, inPane, named, sessionId, report }
}

function terminalNotes(
  terminal: NonNullable<DoctorReport['terminal']>,
  identity: TerminalIdentity,
  inPane: boolean | undefined,
  report: DoctorReport,
  diagnosis: Diagnosis,
) {
  if ('pane' in identity && inPane === false)
    diagnosis.note(
      `This command does not run under the shell of ${json(terminal.name)}. If that is not your terminal, pass \`--terminal ID\`.`,
    )
  if (
    'from' in identity &&
    identity.from !== '--terminal' &&
    report.pane &&
    report.pane.id !== terminal.id
  )
    diagnosis.note(
      `This command runs in ${json(report.pane.name)} (\`${report.pane.id}\`), but \`${identity.from}\` names ${json(terminal.name)}. Unset it if that is wrong.`,
    )
}

function sessionNotes(
  report: DoctorReport,
  named: ReturnType<typeof automationSession>,
  sessionId: ReturnType<typeof parseId>,
  identity: TerminalIdentity | undefined,
  diagnosis: Diagnosis,
  rows: Row[],
) {
  if (named && !sessionId) diagnosis.fail(notSessionId(named.from))
  else if (report.session && 'refused' in report.session)
    diagnosis.fail(
      refusalMessage(identity, report.session.refused) ?? refusalText(report.session.refused),
    )
  else if (report.session) rows.push(...sessionRows(report.session, named?.from))
}

function reportRows(
  { identity, inPane, named, sessionId, report }: Examined,
  diagnosis: Diagnosis,
): Row[] {
  const rows: Row[] = [
    ['canvas', undefined, buildInfo.version + (report ? `, server ${word(report.server)}` : '')],
  ]
  if (!report) return rows
  const { connection, runtime, terminal, refused, capture, allowed } = report
  rows.push(['connection', connection.id, word(connection.name)])
  if (runtime)
    rows.push([
      'runtime',
      runtime.id,
      [runtimeNames[runtime.kind], runtime.version && word(runtime.version)]
        .filter(Boolean)
        .join(' '),
    ])
  const from = identity && identitySources(identity)
  if (terminal && from)
    rows.push(['terminal', terminal.id, `${json(terminal.name)}, from ${from.join(' and ')}`])
  rows.push(['capture', undefined, captureState(report)])
  rows.push(['allowed', undefined, allowedList(allowed)])
  if (refused) {
    const message = refusalMessage(identity, refused) ?? 'This terminal cannot be used.'
    // A command that names no terminal and runs in no pane is not missing one.
    if (identity && ('terminalId' in identity || identity.pane)) diagnosis.fail(message)
    else diagnosis.note(message)
  }
  if (terminal && identity) terminalNotes(terminal, identity, inPane, report, diagnosis)
  if (capture) diagnosis.note(captureMessage(identity, capture) ?? 'Capture is unavailable.')
  sessionNotes(report, named, sessionId, identity, diagnosis, rows)
  return rows
}

function printReport(
  options: { json?: boolean },
  { identity, report }: Examined,
  diagnosis: Diagnosis,
) {
  const sentences = diagnosis.problems.map(sentence)
  if (options.json || !process.stdout.isTTY) {
    const { server, terminal, capture, connection, runtime, refused, allowed, session } =
      report ?? {}
    const from = identity && identitySources(identity)
    process.stdout.write(
      json({
        canvas: { version: buildInfo.version, server },
        connection,
        runtime,
        terminal: terminal && { ...terminal, from },
        refused,
        capture: capture ? { available: false, ...capture } : terminal && { available: true },
        allowed,
        session,
        problems: sentences,
      }) + '\n',
    )
  } else {
    printRows(diagnosis.rows)
    if (sentences.length) process.stdout.write('\n' + sentences.join('\n') + '\n')
  }
}

/** Prints what a command run here would use; 1 when a terminal or session it names is unusable. */
export async function doctor(
  options: OriginOptions & { session?: string; json?: boolean },
): Promise<number> {
  const diagnosis: Diagnosis = {
    rows: [],
    problems: [],
    failed: false,
    fail(message) {
      diagnosis.failed = true
      diagnosis.problems.push(message)
    },
    note(message) {
      diagnosis.problems.push(message)
    },
  }
  const examined = await examine(options, diagnosis)
  diagnosis.rows = reportRows(examined, diagnosis)
  printReport(options, examined, diagnosis)
  return diagnosis.failed ? 1 : 0
}
