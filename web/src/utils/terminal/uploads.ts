import { t } from '../../plugins/i18n.ts'
import { transferError } from '../../api/transfer-error.ts'
import {
  MAX_PASTE_PARTS,
  MAX_UPLOAD_BEGIN_BYTES,
  type PastePart,
} from '../../../../shared/paste.ts'

/** What a card shows of its queue. */
export interface TerminalUploadState {
  id?: string
  name: string
  fileCount?: number
  transferred: number
  total: number
  state: 'waiting' | 'preparing' | 'uploading' | 'completed' | 'cancelled' | 'failed'
  /** Composer sends report as "sent"; text-only ones show no progress at all. */
  kind?: 'upload' | 'send'
  hidden?: boolean
  error?: string
  /** How many batches come after this one. */
  queued?: number
  cancelling?: boolean
  /** Why other files, given meanwhile, were not taken. */
  rejected?: string
}
/** Who sent files that Canvas already holds: the server streams them and reports progress. */
interface Sender {
  name: string
  fileCount: number
  started(): void
  /** The end of it; `error` says why it did not arrive. */
  done(error?: string): void
}
interface Batch {
  id: string
  /** What asks the server to begin. */
  message: object
  /** The files this browser sends. */
  files: File[]
  sender?: Sender
  progress: TerminalUploadState
  request: AbortController
}
interface UploadOptions {
  /** `unavailable` when the terminal will not take what waits for it. */
  readiness(): 'ready' | 'waiting' | 'unavailable'
  unavailableReason(): string
  focus(): void
  send(message: object): boolean
  /** Sends one file to the path the server gave for it. */
  put(path: string, file: File, signal: AbortSignal): Promise<void>
  changed(state: TerminalUploadState | undefined): void
}

const MAX_FILES = 64
const PREPARE_LIMIT_MS = 30_000
const CANCEL_LIMIT_MS = 5000
const FAILURE_SHOWN_MS = 6000
const RESULT_SHOWN_MS = 1800

/**
 * The files and composer texts on their way into one window, whichever card shows it. One batch is
 * under way at a time and the others wait in order. The card shows the first of them; once there
 * is none it shows for a while how the last one ended.
 */
export class TerminalUploads {
  private current?: Batch
  private pending: Batch[] = []
  private outcome?: TerminalUploadState
  private rejected?: string
  private batches = 0
  /** Ends a batch the server does not answer for. */
  private limit?: ReturnType<typeof setTimeout>
  private dismissal?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: UploadOptions) {
    this.options = options
  }

  get hasPending() {
    return this.pending.length > 0
  }
  /** Files are going up from this browser, sharing the way up with the terminal. */
  get transferring() {
    return !!this.current?.files.length && this.current.progress.state === 'uploading'
  }

  /** Tells the card what to show now. */
  private publish() {
    const queue = this.current ? [this.current, ...this.pending] : this.pending
    this.options.changed(
      queue[0]
        ? { ...queue[0].progress, queued: queue.length - 1, rejected: this.rejected }
        : this.outcome,
    )
  }
  /** Keeps how a batch ended, to show it for a while once nothing else is in the queue. */
  private conclude(outcome: TerminalUploadState) {
    this.outcome = outcome
    clearTimeout(this.dismissal)
    this.dismissal = setTimeout(
      () => {
        this.outcome = undefined
        this.publish()
      },
      outcome.state === 'failed' ? FAILURE_SHOWN_MS : RESULT_SHOWN_MS,
    )
    this.publish()
  }

  /** Says why files were not taken. */
  reject(error: string) {
    if (this.current || this.pending.length) {
      this.rejected = error
      this.publish()
    } else this.conclude({ name: '', transferred: 0, total: 0, state: 'failed', error })
  }

  enqueue(files: File[], parts?: PastePart[]) {
    if (!files.length) return
    if (this.options.readiness() === 'unavailable')
      return this.reject(this.options.unavailableReason())
    if (files.some((file) => file.webkitRelativePath))
      return this.reject(t('terminal.upload.foldersUnsupported'))
    const id = String(++this.batches)
    const message = {
      type: 'upload-begin',
      id,
      files: files.map(({ name, size }) => ({ name, size })),
      parts,
    }
    if (
      files.length > MAX_FILES ||
      (parts && parts.length > MAX_PASTE_PARTS) ||
      new TextEncoder().encode(JSON.stringify(message)).length > MAX_UPLOAD_BEGIN_BYTES
    )
      return this.reject(t('terminal.richPaste.tooLarge'))
    this.accept({
      id,
      message,
      files,
      progress: {
        id,
        kind: 'upload',
        name: files.length === 1 ? files[0]!.name : '',
        fileCount: files.length,
        transferred: 0,
        total: files.reduce((sum, file) => sum + file.size, 0),
        state: 'waiting',
      },
      request: new AbortController(),
    })
  }

  /** Queues a composer send, which the server delivers from its own storage. */
  enqueueStored(message: object, sender: Sender) {
    if (this.options.readiness() === 'unavailable')
      return sender.done(this.options.unavailableReason())
    const id = String(++this.batches)
    this.accept({
      id,
      message: { ...message, id },
      files: [],
      sender,
      progress: {
        id,
        kind: 'send',
        name: sender.name,
        fileCount: sender.fileCount,
        hidden: !sender.fileCount,
        transferred: 0,
        total: 0,
        state: 'waiting',
      },
      request: new AbortController(),
    })
  }

  private accept(batch: Batch) {
    this.pending.push(batch)
    this.rejected = undefined
    this.publish()
    this.next()
  }

  /** Begins the next batch if none is under way and the terminal is ready for it. */
  next() {
    const batch = this.pending[0]
    if (this.current || !batch) return
    const readiness = this.options.readiness()
    if (readiness === 'unavailable') return this.invalidate(this.options.unavailableReason())
    if (readiness === 'waiting') return
    this.pending.shift()
    this.current = batch
    batch.progress.state = 'preparing'
    this.publish()
    if (batch.sender) batch.sender.started()
    else this.options.focus()
    if (!this.options.send(batch.message))
      return this.finish('failed', t('terminal.connection.interrupted'))
    this.limit = setTimeout(
      () => this.abandon(batch, t('terminal.upload.prepareTimeout')),
      PREPARE_LIMIT_MS,
    )
  }

  /** Gives up what waits for a terminal that will not take it. */
  invalidate(error: string) {
    if (!this.pending.length) return
    this.dropPending(error)
    this.reject(error)
  }
  /** A composer must learn that its text was not sent. */
  private dropPending(error: string) {
    for (const batch of this.pending.splice(0)) batch.sender?.done(error)
  }

  /** Takes the server's messages about uploads; false for any other message. */
  receive(message: Record<string, unknown>): boolean {
    if (message.type !== 'upload-ready' && message.type !== 'upload-progress') return false
    const batch = this.current
    if (!batch || message.id !== batch.id) return true
    const begun = message.type === 'upload-ready'
    if (batch.progress.cancelling && (begun || message.state === 'uploading')) {
      // It had not begun when it was asked to cancel.
      this.options.send({ type: 'upload-cancel', id: batch.id })
      return true
    }
    clearTimeout(this.limit)
    if (begun) void this.upload(batch, message.urls)
    else this.report(batch, message)
    return true
  }

  private async upload(batch: Batch, paths: unknown) {
    if (
      !Array.isArray(paths) ||
      paths.length !== batch.files.length ||
      !paths.every((path) => /^\/api\/uploads\/[\w-]+$/.test(path))
    )
      return this.abandon(batch, t('terminal.upload.invalidUrl'))
    batch.progress.state = 'uploading'
    this.publish()
    let name = ''
    try {
      for (const [index, file] of batch.files.entries()) {
        name = file.name
        await this.options.put(paths[index], file, batch.request.signal)
        if (this.current !== batch) return
      }
      // The last file commits the batch and inserts its paths on the server.
      this.finish('completed')
    } catch {
      if (this.current !== batch || batch.progress.cancelling) return
      // Release a batch even when a proxy failed before the PUT reached Canvas.
      // This reports failure, preserving earlier files rather than cancelling them.
      this.options.send({ type: 'upload-failed', id: batch.id })
      this.fail(t('terminal.upload.failed'), name)
    }
  }

  private report(batch: Batch, message: Record<string, unknown>) {
    const { progress } = batch
    if (typeof message.total === 'number') progress.total = message.total
    if (typeof message.transferred === 'number') progress.transferred = message.transferred
    if (message.state === 'uploading') {
      progress.state = 'uploading'
      this.publish()
    } else if (message.state === 'completed') this.finish('completed')
    // Cancelling also aborts the request, which the server may notice first.
    else if (message.state === 'cancelled' || progress.cancelling) this.finish('cancelled')
    else this.fail(transferError(message.error), message.failedFile)
  }

  private fail(error: string, file: unknown) {
    this.finish(
      'failed',
      typeof file === 'string' ? t('terminal.upload.fileFailed', { name: file, error }) : error,
    )
  }
  /** Ends a batch the server may still hold. */
  private abandon(batch: Batch, error: string) {
    this.options.send({ type: 'upload-cancel', id: batch.id })
    this.finish('failed', error)
  }
  private finish(state: 'completed' | 'cancelled' | 'failed', error?: string) {
    const batch = this.current
    if (!batch) return
    clearTimeout(this.limit)
    this.current = undefined
    if (state !== 'completed') batch.request.abort()
    if (state === 'failed') this.dropPending(error!)
    this.conclude({ ...batch.progress, state, error, cancelling: false })
    batch.sender?.done(state === 'cancelled' ? t('terminal.upload.cancelled') : error)
    this.next()
  }

  /** Cancels everything in the queue, or dismisses the outcome of what was. */
  cancel() {
    const batch = this.current
    if (!batch && !this.pending.length) return this.clear()
    this.dropPending(t('terminal.upload.cancelled'))
    if (!batch) return this.conclude({ name: '', transferred: 0, total: 0, state: 'cancelled' })
    batch.progress.cancelling = true
    this.options.send({ type: 'upload-cancel', id: batch.id })
    batch.request.abort()
    clearTimeout(this.limit)
    this.limit = setTimeout(() => this.finish('cancelled'), CANCEL_LIMIT_MS)
    this.publish()
  }

  disconnected() {
    this.finish('failed', t('terminal.connection.interrupted'))
  }

  /** Forgets the queue and its outcome. */
  clear() {
    const batch = this.current
    const error = t('terminal.upload.targetChanged')
    this.current = undefined
    this.outcome = undefined
    clearTimeout(this.limit)
    clearTimeout(this.dismissal)
    this.dropPending(error)
    batch?.request.abort()
    batch?.sender?.done(error)
    this.publish()
  }
}
