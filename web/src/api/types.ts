import type { CliSettings, GlobalSettings } from '../../../shared/settings.ts'
import type { AutomationSummary } from '../../../shared/automation.ts'
import type { NavigationOrder } from '../../../shared/navigation-order.ts'
import type { ProgramStatus } from '../../../shared/status.ts'
import type { WindowProgress } from '../../../shared/window-metadata.ts'
import type { CompletionToken } from '../../../shared/completion.ts'
import type { CanvasDirection, CanvasEntry } from '../utils/canvas/canvas-jump.ts'
import type { AssetSummary, AssetView } from '../../../shared/assets.ts'
export type { ProgramStatus } from '../../../shared/status.ts'

export interface Connection {
  id: string
  name: string
  transport: 'local' | 'ssh' | 'connect'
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
export interface PaneResource {
  terminalId?: string
  completion?: CompletionToken
  id: string
  name: string
  active: boolean
  status: ProgramStatus
  agent?: string
  terminalTitle?: string
}
export interface WindowResource {
  terminalId?: string
  id: string
  name: string
  status: ProgramStatus
  /** A program's progress report (OSC 9;4), while the window is open in a browser. */
  progress?: WindowProgress
  panes: PaneResource[]
}
export interface SpaceResource {
  id: string
  name: string
  windows: WindowResource[]
}
export interface RuntimeResource {
  id: string
  name: string
  runtime: 'herdr' | 'hc'
  status: string
  error?: string
  serverVersion?: string
  /** When the server began the read of it, on the server's clock. */
  readAt: number
  spaces: SpaceResource[]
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
  runtimeId: string
  spaceId: string
  windowId: string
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
  runtimeId: string
  windowId: string
  content: string
  version: number
  attachments: Attachment[]
}
export interface SharedState {
  instanceId: string
  revision: number
  navigationOrder: NavigationOrder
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
  preferenceKey: string
  runtimeId: string
  spaceId: string
  windowId: string
  name: string
  subtitle: string
  width: number
  height: number
  available: boolean
  closed?: boolean
  runtimeOffline?: boolean
  status: ProgramStatus
  statusFresh: boolean
  progress?: WindowProgress
  panes: PaneResource[]
  overview: boolean
  focus: boolean
  mobile?: boolean
  /** `spaceId` is the space that holds the window now, where the new tab opens. */
  newWindow?: { spaceId: string; pending(): boolean; create(): void }
  canvasJump?: {
    /** The canvases beside this one that also hold the window. */
    previous?: CanvasEntry
    next?: CanvasEntry
    go(direction: CanvasDirection, focus: 'terminal' | 'button' | undefined): void
  }
  onAction: (action: string, id: string) => void
  onResize: (id: string, width: number, height: number, x?: number, y?: number) => void
  onResizeStart: (id: string, bounds: Omit<NodeLayout, 'id'>) => void
}
export interface NoteData extends NoteCanvasNode {
  canvasId: string
  zoomKey: string
  scrollKey: string
  canPersistView: () => boolean
  mobile?: boolean
  focus?: boolean
  onResize: (id: string, width: number, height: number, x?: number, y?: number) => void
  onResizeStart: (id: string, bounds: Omit<NodeLayout, 'id'>) => void
  onChange: (id: string, patch: NotePatch) => void
  onAttachment: (value: import('../composables/notes/note-uploads.ts').NoteInsertion) => void
  onFlush: () => void
  onAction: (action: string, id: string) => void
}
export interface AssetData extends AssetCanvasNode {
  zoomKey: string
  instanceKey: string
  canvasId: string
  canPersistView: () => boolean
  mobile?: boolean
  focus?: boolean
  onResize: TerminalData['onResize']
  onResizeStart: (id: string, bounds: Omit<NodeLayout, 'id'>) => void
  onRemove: (id: string) => void
  onAction?: (action: string, id: string) => void
}
