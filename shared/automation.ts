import type { TerminalRef } from './ids.ts'
import type { Edit, Operation, Permission, Rule } from './operations.ts'

// Automation: a session a terminal starts with `canvas automation`, through which it reads and
// drives other terminals. Every viewer of a window holds its automation on the window's channel,
// as its recording; the shared state holds the prompts waiting, the sessions that run and whether
// each is at work, and a revision; the Automation page fetches the sessions, ended ones too, a page
// at a time, and one session's timeline.

export const automationPresets = ['view', 'assist', 'auto', 'unsafe'] as const
export type AutomationPreset = (typeof automationPresets)[number]
/** What a session asks for on one terminal: to read it, or to take it over and type into it. */
export type AutomationAccess = 'read' | 'take'

/**
 * What settles a prompt: a person's answer — the preset answers change the whole session — or
 * `expired`, which no answer before its deadline denies, as a person's deny does.
 */
export type AutomationAnswer =
  'deny' | 'once' | 'session' | 'preset-view' | 'preset-unsafe' | 'expired'

export interface OperationPrompt {
  operation: Permission
  scope: string
  label: string
  /** The specific action when multiple actions share a permission. */
  action?: Operation
}

/** A request waiting for a person, shown in every browser that has Automation on. */
export type AutomationPrompt = (
  | (TerminalRef & { operation?: never; scope?: never; label?: never })
  | (OperationPrompt & { terminalId?: never })
) & {
  id: string
  sessionId: string
  /** The name the session gave itself; where it started is what identifies it. */
  name: string
  origin: { connectionId: string; runtimeId?: string; terminalId?: string }
  access: AutomationAccess
  /** When it was asked, and when no answer denies it, on the server's clock. */
  askedAt: number
  expiresAt: number
}

/** A window a session has taken over: everyone else may only read it meanwhile. */
export interface AutomationTakeover extends TerminalRef {
  sessionId: string
  name: string
  takenAt: number
}

/** A session: its id, the name it gave itself, and where it started. */
export interface AutomationSessionSummary {
  id: string
  name: string
  /** Connection-owned sessions may have no originating runtime. */
  connectionId: string
  runtimeId?: string
  terminalId?: string
}

/**
 * Whether a session is at work, as an agent is: it holds a terminal, has a request in flight or a
 * question waiting for a person, or made a request within the last minute. Else it is idle.
 */
export type AutomationSessionState = 'active' | 'idle'
/** How long after its last request a session still counts as at work. */
export const AUTOMATION_ACTIVE_MS = 60_000

/** What every browser holds: the sessions that run, a few per connection, and what waits. */
export interface AutomationSummary {
  /** Changes with every change, so the page knows to fetch again. */
  revision: number
  /** The sessions that run, the newest first. */
  sessions: Array<{ id: string; name: string; state: AutomationSessionState }>
  prompts: AutomationPrompt[]
  /** Windows a session holds now: their status stays quiet for everyone else. */
  takeovers: TerminalRef[]
  edits?: Edit[]
}
/** A window's automation, as every viewer of it holds it: a window state, like its recording. */
export interface AutomationWindowState {
  type: 'automation'
  /** The session holding the window: people may only read it meanwhile. */
  takeover: { sessionId: string; name: string } | null
  /** People keep the window to themselves: no session may take it over. */
  exclusive: boolean
}

/** A permission a person gave a session on one window for as long as the session lasts. */
export interface AutomationGrant extends TerminalRef {
  access: AutomationAccess
}

/** A session as the Automation page shows it, running or ended. */
export interface AutomationSessionView extends AutomationSessionSummary {
  rules?: Rule[]
  preset: AutomationPreset
  createdAt: number
  activeAt: number
  /** When it ended, and why; a session that runs has not. */
  ended?: { at: number; reason: AutomationEndReason }
  /** With the names their terminals had when granted, which the page shows once they are gone. */
  grants: Array<AutomationGrant & AutomationLogTarget>
  takeovers: AutomationTakeover[]
  /** Reads and writes in the last hour, of every terminal together. */
  recent: { reads: number; writes: number }
  /** Every terminal it touched, what it may do there now, and what it did: its own page lists them. */
  terminals: AutomationTerminalView[]
  /** Its timeline as time windows, newest first: the few latest on a card, every one on its page. */
  timeline: AutomationDot[]
}

/**
 * A terminal a session touched: where it stands now (a grant, a takeover, or nothing) and what
 * the session did there. One that was only granted and never used is still one it may touch.
 */
export interface AutomationTerminalView extends AutomationLogTarget {
  /** The session grant only. A one-time takeover ends without leaving this right behind. */
  access: AutomationAccess | null
  /** It holds the terminal right now. */
  taken: boolean
  once?: boolean
  /** A person keeps the terminal to themselves. */
  exclusive: boolean
  reads: number
  writes: number
  /** When it last did anything there, or was granted it. */
  lastAt: number
}

/**
 * The timeline in time windows: rows whose spans touch, or come within the row quiet window of
 * each other, are one dot. A card shows a few dots, a session's page every one it keeps.
 */
export interface AutomationDot {
  id: number
  from: number
  to: number
  /** Its rows, newest first, as they were written. */
  rows: AutomationLogRow[]
}

/** A terminal named in the log as it was called then, kept after renames and removal. */
export interface AutomationLogTarget extends TerminalRef {
  connection: string
  window: string
}

/** Why a session ended, or a takeover was released. */
export type AutomationEndReason =
  | 'end'
  | 'revoked'
  | 'disabled'
  | 'connection'
  | 'changed'
  | 'runtime'
  | 'runtime-changed'
  | 'terminal'
  | 'idle'
  | 'lost'
export type AutomationReleaseReason =
  'release' | 'revoked' | 'closed' | 'idle' | 'ended' | 'lost' | 'rights'

/**
 * One authorization event. Repeats of the same event on the same terminal within a row's time
 * window are one row with a count.
 */
export type AutomationEvent =
  | { event: 'start' }
  | {
      event: 'operation'
      operation: Permission | 'terminals.upload' | 'upload'
      label: string
      objectId?: string
      result: string
    }
  | { event: 'end'; reason: AutomationEndReason }
  | { event: 'answer'; access: AutomationAccess; answer: AutomationAnswer | 'expired' }
  | { event: 'preset'; preset: AutomationPreset }
  | { event: 'grant'; access: AutomationAccess }
  | { event: 'grant-revoked'; access: AutomationAccess }
  | { event: 'take' }
  | { event: 'release'; reason: AutomationReleaseReason }
  | { event: 'refused'; access: AutomationAccess; because: 'origin' | 'exclusive' | 'taken' }

interface LogRowBase {
  id: number
  from: number
  to: number
}
/** What a session did in one time window: reads and writes per terminal, never their content. */
export interface AutomationActivityRow extends LogRowBase {
  kind: 'activity'
  terminals: Array<AutomationLogTarget & { reads: number; writes: number }>
}
export type AutomationEventRow = LogRowBase & {
  kind: 'event'
  count: number
  target?: AutomationLogTarget
} & AutomationEvent
export type AutomationLogRow = AutomationActivityRow | AutomationEventRow

/**
 * A name as automation says it, whoever chose it (a session, a program titling its window): one
 * line, with controls, format characters (which reorder text), line breaks and the double
 * quotation marks sentences put around names made spaces: a name can neither reorder a sentence
 * nor close its quotes.
 */
export const readableName = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"“”„‟«»「」『』＂]/gu, ' ').trim()

/** A row takes events while they come within 5 minutes of each other, for at most an hour. */
export const AUTOMATION_ROW_QUIET_MS = 5 * 60_000
export const AUTOMATION_ROW_CAP_MS = 60 * 60_000
