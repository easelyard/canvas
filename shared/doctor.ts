// What `canvas doctor` asks Canvas, and how Canvas says which terminal a command comes from.
import type { AutomationAccess, AutomationPreset } from './automation.ts'
import type { Edit, Rule } from './operations.ts'
import type { CliSettings } from './settings.ts'

/** Why the terminal a command names, or the pane it runs in, is not one Canvas can use. */
export type OriginRefusal =
  | 'connection-offline'
  | 'runtime-not-found'
  | 'runtime-offline'
  | 'pane-not-found'
  | 'terminal-not-found'

/** A refusal as every command receives it: a reason, and the names its message needs. */
export interface Refusal {
  reason: string
  [detail: string]: unknown
}

/** A terminal as an automation session is told of it. */
export interface SessionTerminal {
  id: string
  name: string
  /** Its connection, runtime and name. */
  path: string
  offline?: boolean
}

export interface SessionStatus {
  id: string
  name: string
  preset: AutomationPreset
  rules: Rule[]
  edits: Edit[]
  origin?: SessionTerminal
  grants: Array<SessionTerminal & { access: AutomationAccess }>
  takeovers: SessionTerminal[]
}

export interface DoctorReport {
  /** The server's version. */
  server: string
  connection: { id: string; name: string }
  runtime?: { id: string; kind: 'hc' | 'herdr'; version?: string }
  terminal?: { id: string; name: string }
  /** Why there is no terminal, when the command named one or runs in a pane. */
  refused?: Refusal
  /** The terminal of the pane the command runs in, when it names another. */
  pane?: { id: string; name: string }
  /** Why a capture would be refused now; none when it would start, or when no terminal is known. */
  capture?: Refusal
  allowed: CliSettings
  session?: SessionStatus | { refused: Refusal }
}
