import type { CliSettings, GlobalSettings } from '../../../shared/settings.ts'
import type { AutomationSummary } from '../../../shared/automation.ts'
import type { NavigationOrder } from '../../../shared/navigation-order.ts'
import type { ProgramStatus, RuntimeStatus } from '../../../shared/status.ts'
import type { WindowProgress } from '../../../shared/window-metadata.ts'
import type { CompletionToken } from '../../../shared/completion.ts'
import type { AssetSummary, AssetView } from '../../../shared/assets.ts'
import type { StateVersion } from '../../../shared/state-version.ts'
import type { Transport } from '../../../shared/connection-endpoint.ts'
export type { ProgramStatus, RuntimeStatus } from '../../../shared/status.ts'

export interface Connection {
  id: string
  name: string
  transport: Transport
  target?: string
  sshIdentityFile?: string
  sshKnownHostsFile?: string
  /** The connection's own CLI answers; each absent one follows the global default. */
  cli?: Partial<CliSettings>
}
export interface Runtime {
  id: string
  connectionId: string
  name: string
  runtime: 'herdr' | 'hc'
  herdrSession?: string
  herdrSocket?: string
}
export interface PaneSnapshot {
  completion?: CompletionToken
  id: string
  name: string
  active: boolean
  status: ProgramStatus
  agent?: string
  terminalTitle?: string
}
export interface TerminalSnapshot {
  id: string
  name: string
  status: ProgramStatus
  /** A program's progress report (OSC 9;4), while the window is open in a browser. */
  progress?: WindowProgress
  panes: PaneSnapshot[]
}
export interface SpaceSnapshot {
  id: string
  name: string
  terminals: TerminalSnapshot[]
}
export interface RuntimeSnapshot {
  id: string
  name: string
  runtime: 'herdr' | 'hc'
  status: RuntimeStatus
  error?: string
  serverVersion?: string
  /** When the server began the read of it, on the server's clock. */
  readAt: number
  /** The server's sequence when this state was published: the newer revision wins. */
  revision: number
  spaces: SpaceSnapshot[]
}
export interface NodeLayout {
  id: string
  x: number
  y: number
  width: number
  height: number
}
export interface TerminalCanvasNode extends NodeLayout {
  type: 'terminal'
}
export type NoteColor = 'yellow' | 'blue' | 'green' | 'pink' | 'neutral'
export interface NoteCanvasNode extends NodeLayout {
  type: 'note'
  title: string
  content: string
  color: NoteColor
  attachments?: Attachment[]
}
export interface Attachment {
  id: string
  filename: string
  size: number
  /** The SHA-256 of its content, which names the stored blob. */
  hash: string
  mime: string
  createdAt: number
  originPreview?: boolean
}
export interface AssetCanvasNode extends NodeLayout {
  type: 'asset'
  asset: AssetView
}
export type CanvasNode = TerminalCanvasNode | NoteCanvasNode | AssetCanvasNode
export const isTerminalNode = (node: CanvasNode): node is TerminalCanvasNode =>
  node.type === 'terminal'
export type NotePatch = Partial<Pick<NoteCanvasNode, 'title' | 'content' | 'color'>>
export interface Canvas {
  id: string
  name: string
  nodes: CanvasNode[]
  snapToGrid?: boolean
  background?: { url: string; opacity: number } | null
}
export interface WindowSize {
  width: number
  height: number
}
/** A terminal window's draft: a note owned by the native window. */
export interface ComposerView {
  id: string
  terminalId: string
  content: string
  version: number
  attachments: Attachment[]
}
export interface SharedState extends StateVersion {
  navigationOrder: NavigationOrder
  allowedTransports: Connection['transport'][]
  connections: Connection[]
  runtimes: Runtime[]
  canvases: Canvas[]
  unplacedNotes: NoteCanvasNode[]
  overviewBackground: Canvas['background']
  workingSetBackground: Canvas['background']
  windowSizes: Record<string, WindowSize>
  composers: Record<string, ComposerView>
  windowReads: Record<string, number>
  settings: GlobalSettings
  /** Assets are listed a page at a time; every viewer holds only this. */
  assets: AssetSummary
  /** What every viewer must know of automation: its sessions and the prompts waiting. */
  automation: AutomationSummary
}
export interface TerminalData {
  canvasId: string
  preferenceKey: string
  runtimeId: string
  terminalId: string
  name: string
  subtitle: string
  available: boolean
  closed: boolean
  runtimeOffline: boolean
  runtimeStatus?: RuntimeStatus
  status: ProgramStatus
  statusFresh: boolean
  progress?: WindowProgress
  panes: PaneSnapshot[]
  overview: boolean
  focus: boolean
  mobile: boolean
  nativeSpaceId?: string
}
interface CardData {
  canvasId: string
  instanceKey: string
  revision: number
  zoomKey: string
  mobile: boolean
  focus: boolean
}
export interface NoteData extends NoteCanvasNode, CardData {
  scrollKey: string
}
export interface AssetData extends AssetCanvasNode, CardData {}
