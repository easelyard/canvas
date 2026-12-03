// Automation: a session a terminal starts with `canvas automation`, through which it reads and
// drives other terminals. Every viewer of a window holds its automation on the window's channel,
// as its recording; the shared state holds the prompts waiting, the sessions that run and whether
// each is at work, and a revision; the Automation page fetches the sessions, ended ones too, a page
// at a time, and one session's timeline.

/**
 * A session's id: `as_` and ten Crockford base32 digits (50 random bits), as a typed API key is
 * written, recognisable in a .env or a log and one selection to copy. It is what every command
 * after `start` names, so it is short; it is no secret: only the connection that started it uses it.
 */
export const automationSessionId = /^as_[0-9a-hjkmnp-tv-z]{10}$/
const crockford = '0123456789abcdefghjkmnpqrstvwxyz'
/** A new session id, from 10 random bytes (5 bits each, so every digit is equally likely). */
export const newAutomationSessionId = (random: Uint8Array) =>
  'as_' + Array.from(random.subarray(0, 10), (byte) => crockford[byte & 31]).join('')
/**
 * An id as a person or a program may write it: any case, I and L for 1, O for 0, as Crockford
 * reads them; undefined when it is no session id.
 */
export function parseAutomationSessionId(text: string): string | undefined {
  const value = text.trim().toLowerCase()
  if (!value.startsWith('as_')) return
  const id = 'as_' + value.slice(3).replace(/[il]/g, '1').replace(/o/g, '0')
  return automationSessionId.test(id) ? id : undefined
}

/** What a session may do without asking: nothing, read every terminal, or also take any over. */
export type AutomationTrust = 'none' | 'read' | 'readwrite'
export const automationTrusts = ['none', 'read', 'readwrite'] as const satisfies AutomationTrust[]
/** What a session asks for on one terminal: to read it, or to take it over and type into it. */
export type AutomationAccess = 'read' | 'take'

/** Whether a trust covers an access without a grant. */
export const trustCovers = (trust: AutomationTrust, access: AutomationAccess) =>
  trust === 'readwrite' || (trust === 'read' && access === 'read')

/** One terminal window, as the shared state names it. */
export interface AutomationWindow {
  sourceId: string
  windowId: string
}

/** A person's answer to a prompt; the trust answers change the whole session. */
export type AutomationAnswer = 'deny' | 'once' | 'session' | 'trust-read' | 'trust-readwrite'

/** A request waiting for a person, shown in every browser that has Automation on. */
export interface AutomationPrompt extends AutomationWindow {
  id: string
  sessionId: string
  /** The name the session gave itself; where it started is what identifies it. */
  name: string
  origin: { sourceId: string; windowId?: string }
  access: AutomationAccess
  /** When it was asked, and when no answer denies it, on the server's clock. */
  askedAt: number
  expiresAt: number
}

/** A window a session has taken over: everyone else may only read it meanwhile. */
export interface AutomationTakeover extends AutomationWindow {
  sessionId: string
  name: string
  takenAt: number
}

/** A session: its id, the name it gave itself, and where it started. */
export interface AutomationSessionSummary {
  id: string
  name: string
  sourceId: string
  windowId?: string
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
}
/** The summary of no automation: no sessions, nothing waiting. */
export const noAutomation = (): AutomationSummary => ({ revision: 0, sessions: [], prompts: [] })

/** A window's automation, as every viewer of it holds it: a window state, like its recording. */
export interface AutomationWindowState {
  type: 'automation'
  /** The session holding the window: people may only read it meanwhile. */
  takeover: { sessionId: string; name: string } | null
  /** People keep the window to themselves: no session may take it over. */
  exclusive: boolean
}

/** A permission a person gave a session on one window for as long as the session lasts. */
export interface AutomationGrant extends AutomationWindow {
  access: AutomationAccess
}

/** A session as the Automation page shows it, running or ended. */
export interface AutomationSessionView extends AutomationSessionSummary {
  trust: AutomationTrust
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
  /** What it may do there now: `take` covers reading too; nothing when it has no grant or takeover. */
  access: AutomationAccess | null
  /** It holds the terminal right now. */
  taken: boolean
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
export interface AutomationLogTarget extends AutomationWindow {
  connection: string
  window: string
}

/** Why a session ended, or a takeover was released. */
export type AutomationEndReason =
  'end' | 'revoked' | 'disabled' | 'connection' | 'changed' | 'terminal' | 'idle' | 'lost'
export type AutomationReleaseReason =
  'release' | 'revoked' | 'closed' | 'idle' | 'ended' | 'lost' | 'rights'

/**
 * One authorization event. Repeats of the same event on the same terminal within a row's time
 * window are one row with a count.
 */
export type AutomationEvent =
  | { event: 'start' }
  | { event: 'end'; reason: AutomationEndReason }
  | { event: 'answer'; access: AutomationAccess; answer: AutomationAnswer | 'expired' }
  | { event: 'trust'; trust: AutomationTrust }
  | { event: 'grant'; access: AutomationAccess }
  | { event: 'grant-revoked'; access: AutomationAccess }
  | { event: 'take' }
  | { event: 'release'; reason: AutomationReleaseReason }
  | { event: 'refused'; access: AutomationAccess; because: 'exclusive' | 'taken' }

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
