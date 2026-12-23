import type { AccountStore } from '../account.ts'
import type { AssetStore } from '../assets.ts'
import type { PasswordAttempts } from '../auth.ts'
import type { AutomationService } from '../automation/service.ts'
import type { CaptureService } from '../capture.ts'
import type { CompletionReads } from '../completion-reads.ts'
import type { ConnectionWatchers } from '../connection-watchers.ts'
import type { DownloadService } from '../downloads.ts'
import type { LiveService } from '../live.ts'
import type { MediaFiles } from '../media-files.ts'
import type { MediaTickets } from '../media.ts'
import type { OriginPreviewService } from '../origin-preview.ts'
import type { RecordingService } from '../recording.ts'
import type { Store } from '../state.ts'
import type { TerminalManager } from '../terminals.ts'
import type { UploadService } from '../uploads.ts'
import type { UrlForwardService } from '../url-forward.ts'
import type { WindowFileService } from '../window-files.ts'
import type { WriteOrder } from '../write-order.ts'

/** What the server gives the API. */
export interface AppServices {
  store: Store
  accounts: AccountStore
  allowedOrigins: ReadonlySet<string>
  assets: AssetStore
  automation: AutomationService
  captures: CaptureService
  completionReads: CompletionReads
  downloads: DownloadService
  live: LiveService
  originPreviews: OriginPreviewService
  recordings: RecordingService
  terminals: TerminalManager
  uploads: UploadService
  urlForwards: UrlForwardService
  watchers: ConnectionWatchers
  windowFiles: WindowFileService
  /** Ends all the server has under way with a connection's machine. */
  closeConnection(id: string): void | Promise<void>
}

/** What every route handler reaches: the services, and what the API keeps for itself. */
export interface RouteContext extends AppServices {
  /** Composer, note and layout writes share one order. */
  order: WriteOrder
  passwordAttempts: PasswordAttempts
  mediaFiles: MediaFiles
  /** Issued to a session, and opened by whoever has the link. */
  mediaTickets: MediaTickets
}

export interface AppEnv {
  Variables: {
    app: RouteContext
    session: string
  }
}
