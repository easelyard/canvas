// What Canvas stores and shows: the schemas of its records, and the shapes built from them.
import { z } from 'zod'
import { idPattern, type TerminalRef } from '../shared/ids.ts'
import { connectionIdentity } from '../shared/connection-endpoint.ts'
import { isRuntimeSession } from '../shared/runtime-settings.ts'
import { isRuntimeSocket } from '../shared/socket-path.ts'
import { MAX_CANVAS_ITEMS } from '../shared/system-canvases.ts'
import type { GlobalSettings } from '../shared/settings.ts'
import type { AutomationSummary } from '../shared/automation.ts'
import type { AssetSummary, AssetView } from '../shared/assets.ts'
import type { NavigationOrder } from '../shared/navigation-order.ts'
import type { StateVersion } from '../shared/state-version.ts'
import { cliSchema } from './settings.ts'

/** The ways a machine can be reached; the server may allow only some of them. */
export const transports = ['local', 'ssh', 'connect'] as const
export type Transport = (typeof transports)[number]

export const connectionSchema = z
  .object({
    id: z.string().regex(idPattern('connection')).optional(),
    name: z.string().trim().min(1).max(100),
    transport: z.enum(transports),
    target: z.string().max(500).optional(),
    sshIdentityFile: z.string().max(1000).optional(),
    sshKnownHostsFile: z.string().max(1000).optional(),
    cli: cliSchema.partial().strict().optional(),
  })
  .strict()
  .refine((s) => s.transport !== 'ssh' || !!s.target?.trim(), 'SSH target is required')
export const runtimeInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    runtime: z.enum(['herdr', 'hc']),
    herdrSession: z.preprocess(
      (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
      z
        .string()
        .trim()
        .refine(isRuntimeSession, 'Use letters, digits, dots, dashes or underscores')
        .optional(),
    ),
    herdrSocket: z.preprocess(
      (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
      z.string().trim().max(1000).optional(),
    ),
  })
  .strict()
  .refine(({ runtime, herdrSocket }) => !herdrSocket || isRuntimeSocket(runtime, herdrSocket), {
    path: ['herdrSocket'],
    message: 'Use an absolute socket path or a named pipe',
  })
export type Connection = z.infer<typeof connectionSchema> & {
  id: string
}
export type Runtime = z.infer<typeof runtimeInputSchema> & { id: string; connectionId: string }
export type RuntimeConnection = Runtime & {
  connectionName: string
  transport: Connection['transport']
  target?: string
  sshIdentityFile?: string
  sshKnownHostsFile?: string
  cli?: Connection['cli']
}

export function connectionRuntime(connection: Connection, runtime: Runtime): RuntimeConnection {
  if (runtime.connectionId !== connection.id) throw new Error('Runtime not found')
  return {
    ...runtime,
    connectionName: connection.name,
    transport: connection.transport,
    target: connection.target,
    sshIdentityFile: connection.sshIdentityFile,
    sshKnownHostsFile: connection.sshKnownHostsFile,
    cli: connection.cli,
  }
}

export interface ResolvedRuntime {
  connection: Connection
  runtime: RuntimeConnection
}

/** The Connection a joined record belongs to: a runtime names its owner, never itself. */
export const connectionIdOf = (connection: Connection | RuntimeConnection): string =>
  'connectionId' in connection ? connection.connectionId : connection.id

export function connectionKey(connection: Connection | RuntimeConnection): string {
  const runtime = 'connectionId' in connection
  return JSON.stringify([
    connectionIdOf(connection),
    ...Object.values(connectionIdentity(connection)),
    ...(runtime
      ? [
          connection.id,
          connection.runtime,
          connection.herdrSession || null,
          connection.herdrSocket || null,
        ]
      : []),
  ])
}
export const nodeLayoutSchema = z
  .object({
    id: z.string().min(1).max(150),
    x: z.number().finite().min(-1e7).max(1e7),
    y: z.number().finite().min(-1e7).max(1e7),
    width: z.number().min(240).max(4000),
    height: z.number().min(160).max(3000),
  })
  .strict()
const terminalNodeSchema = nodeLayoutSchema
  .extend({
    type: z.literal('terminal'),
    id: z.string().regex(idPattern('terminal')),
  })
  .strict()
export const noteColorSchema = z.enum(['yellow', 'blue', 'green', 'pink', 'neutral'])
export const noteCardSchema = nodeLayoutSchema.extend({
  type: z.literal('note'),
  id: z.string().regex(idPattern('note')),
})
export const noteNodeSchema = noteCardSchema.extend({
  title: z.string().max(200).default(''),
  content: z.string().max(200_000).default(''),
  color: noteColorSchema.default('yellow'),
})
export const noteDocument = noteNodeSchema
  .pick({ id: true, title: true, content: true, color: true })
  .strip()
export type Note = z.infer<typeof noteDocument>
export const defaultNoteLayout = { type: 'note' as const, x: 80, y: 80, width: 320, height: 240 }
/** A card showing one Asset; every canvas may show any Asset. */
const assetNodeSchema = nodeLayoutSchema
  .extend({
    type: z.literal('asset'),
    id: z.string().regex(idPattern('asset')),
  })
  .strict()
export const itemSchema = z.discriminatedUnion('type', [
  terminalNodeSchema,
  noteCardSchema,
  assetNodeSchema,
])
export type TerminalNode = z.infer<typeof terminalNodeSchema>
export type NoteNode = z.infer<typeof noteNodeSchema>
export type AssetNode = z.infer<typeof assetNodeSchema>
export type CanvasNode = z.infer<typeof itemSchema>
export type Attachment = {
  id: string
  filename: string
  size: number
  /** The SHA-256 of its content, which names the blob. */
  hash: string
  mime: string
  createdAt: number
  originPreview?: boolean
}
/** Connection provenance stays server-side; browsers receive only the capability. */
export interface FileOrigin {
  connectionId: string
  connectionKey: string
  path: string
}
export type AssetNodeView = AssetNode & { asset: AssetView }
export type NoteNodeView = NoteNode & { attachments: Attachment[] }
/**
 * A staged download's terminal, and how its file was read there: by `canvas open` (the CLI) or a
 * scan's open. An Asset made from it belongs to that terminal and records it as its provenance.
 */
export interface StagedFrom extends TerminalRef {
  runtimeId: string
  kind: 'cli' | 'scan'
  /** The connection's and window's names when the file was read. */
  connection: string
  window?: string
}
/** Who owns an attachment. */
export type AttachmentOwner = { noteId: string } | { composer: TerminalRef }
/** What an upload is for: its owner, or (staged) a download. */
export type AttachmentContext = { origin?: FileOrigin } & (AttachmentOwner | { staged: StagedFrom })
/** Stored content under a filename, as a pasted file names it. */
export interface StoredFile {
  hash: string
  filename: string
}
/** A terminal's draft: a note owned by its terminal instead of a canvas. */
export interface Composer extends TerminalRef {
  id: string
  content: string
  version: number
}
export type ComposerView = Composer & { attachments: Attachment[] }
export const isTerminalNode = (node: CanvasNode): node is TerminalNode => node.type === 'terminal'
export const canvasSchema = z
  .object({
    id: z.string().regex(idPattern('canvas')).optional(),
    name: z.string().trim().min(1).max(100),
    nodes: z
      .array(itemSchema)
      .max(MAX_CANVAS_ITEMS)
      .refine(
        (nodes) => new Set(nodes.map((node) => node.id)).size === nodes.length,
        'Duplicate card id',
      )
      .default([]),
    snapToGrid: z.boolean().optional(),
  })
  .strict()
export type Canvas = z.infer<typeof canvasSchema> & { id: string }
export type CanvasBackground = { url: string; opacity: number }
export type CanvasView = Omit<Canvas, 'nodes'> & {
  nodes: Array<TerminalNode | AssetNodeView | NoteNodeView>
  background: CanvasBackground | null
}
export type WindowSize = { width: number; height: number }
export type SharedState = StateVersion & {
  navigationOrder: NavigationOrder
  settings: GlobalSettings
  allowedTransports: Transport[]
  connections: Connection[]
  runtimes: Runtime[]
  canvases: CanvasView[]
  unplacedNotes: NoteNodeView[]
  overviewBackground: CanvasBackground | null
  workingSetBackground: CanvasBackground | null
  windowSizes: Record<string, WindowSize>
  composers: Record<string, ComposerView>
  windowReads: Record<string, number>
  /** Assets are listed a page at a time; every viewer holds only this. */
  assets: AssetSummary
  /** What every viewer must know of automation: takeovers, kept windows and prompts. */
  automation: AutomationSummary
}
export class LayoutConflict extends Error {}
