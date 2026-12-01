// Automation: a session a terminal starts with `canvas automation`, through which it reads and
// drives other terminals. Every viewer of a window holds its automation on the window's channel,
// as its recording; the shared state holds only the prompts waiting, a count and a revision, and
// the Automation page fetches its sessions a page at a time, and the log.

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

/** A session as every viewer knows it: enough to mark the terminal it started from. */
export interface AutomationSessionSummary {
  id: string
  name: string
  sourceId: string
  windowId?: string
}

/** What every browser holds, however many sessions run; the Automation page fetches the rest. */
export interface AutomationSummary {
  /** Changes with every change, so the page knows to fetch again. */
  revision: number
  /** How many sessions run, as the Assets summary counts Assets. */
  count: number
  prompts: AutomationPrompt[]
}
/** The summary of no automation: no sessions, nothing waiting. */
export const noAutomation = (): AutomationSummary => ({ revision: 0, count: 0, prompts: [] })

/** A window's automation, as every viewer of it holds it: a window state, like its recording. */
export interface AutomationWindowState {
  type: 'automation'
  /** The session holding the window: people may only read it meanwhile. */
  takeover: { sessionId: string; name: string } | null
  /** People keep the window to themselves: no session may take it over. */
  exclusive: boolean
  /** The sessions started in the window's panes, at most one each. */
  sessions: Array<{ id: string; name: string }>
}

/** A permission a person gave a session on one window for as long as the session lasts. */
export interface AutomationGrant extends AutomationWindow {
  access: AutomationAccess
}

export interface AutomationSessionView extends AutomationSessionSummary {
  trust: AutomationTrust
  createdAt: number
  activeAt: number
  /** With the names their terminals had when granted, which the page shows once they are gone. */
  grants: Array<AutomationGrant & AutomationLogTarget>
  takeovers: AutomationTakeover[]
}

/** A terminal named in the log as it was called then, kept after renames and removal. */
export interface AutomationLogTarget extends AutomationWindow {
  connection: string
  window: string
}

/** Why a session ended, or a takeover was released. */
export type AutomationEndReason =
  | 'end'
  | 'replaced'
  | 'revoked'
  | 'disabled'
  | 'connection'
  | 'changed'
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
  | { event: 'end'; reason: AutomationEndReason }
  | { event: 'answer'; access: AutomationAccess; answer: AutomationAnswer | 'expired' }
  | { event: 'trust'; trust: AutomationTrust }
  | { event: 'grant-revoked'; access: AutomationAccess }
  | { event: 'take' }
  | { event: 'release'; reason: AutomationReleaseReason }
  | { event: 'refused'; access: AutomationAccess; because: 'exclusive' | 'taken' }

interface LogRowBase {
  id: number
  sessionId: string
  /** The session's name when the row was written. */
  name: string
  from: number
  to: number
  /** That session still runs: the row leads to it. */
  live: boolean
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

/** The Automation page's log; its sessions come a page at a time (`Page<AutomationSessionView>`). */
export interface AutomationView {
  log: AutomationLogRow[]
  /** Rows the log no longer keeps, by count or by age. */
  dropped: number
}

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
