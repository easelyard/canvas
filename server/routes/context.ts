import type { Account } from '../account.ts'
import type { AssetStore } from '../assets.ts'
import type { AutomationService } from '../automation/service.ts'
import type { CompletionReads } from '../completion-reads.ts'
import type { DownloadService } from '../downloads.ts'
import type { DownloadResponse } from '../media.ts'
import type { ConnectionWatchers } from '../connection-watchers.ts'
import type { FileOrigin, Connection } from '../model.ts'
import type { Store } from '../state.ts'
import type { TerminalManager } from '../terminals.ts'
import type { RecordingService } from '../recording.ts'
import type { LiveService } from '../live.ts'
import type { UploadService } from '../uploads.ts'
import type { WindowFileService } from '../window-files.ts'
import type { WriteOrder } from '../write-order.ts'

/** What the server gives the API beyond its store and terminals; each part is optional. */
export interface AppOptions {
  completionReads?: CompletionReads
  watchers?: ConnectionWatchers
  updateAccount?: (username: string, password?: string) => void
  allowedOrigins?: ReadonlySet<string>
  openDownload?: (ticket: string, sessionId: string) => Promise<DownloadResponse | undefined>
  /** Previews a staged download from its original directory on its connection. */
  previewFile?: (
    ticket: string,
    sessionId: string,
    publicBase: string,
  ) => Promise<{ id: string; url: string }>
  closeOpenCommands?: (connectionId: string) => void | Promise<void>
  assets?: AssetStore
  /** The staged file a download ticket of this session names. */
  staged?: DownloadService['staged']
  /** Previews an HTML or Markdown file from its original directory on its connection. */
  previewOrigin?: (
    origin: FileOrigin | undefined,
    sessionId: string,
    publicBase: string,
  ) => Promise<{ id: string; url: string }>
  uploads?: UploadService
  windowFiles?: WindowFileService
  recordings?: RecordingService
  live?: LiveService
  openUrl?: (
    connection: Connection,
    url: string,
    sessionId: string,
  ) => { url: string; forwarded: boolean }
  automation?: AutomationService
  /** Ends a captured application; false when it is gone. */
  stopCapture?(id: string, sessionId: string): boolean
}

/** What every route handler reaches through `c.var`: the app's services and the session. */
export interface AppEnv {
  Variables: {
    app: RouteContext
    session: string
  }
}

/** What every group of routes is given. */
export interface RouteContext {
  store: Store
  account: Account
  terminals: TerminalManager
  options: AppOptions
  /** Composer, note and layout writes share one order. */
  order: WriteOrder
  origins: ReadonlySet<string>
  /** The connection with this id; throws when there is none. */
  getConnection(id: string): Connection
}
