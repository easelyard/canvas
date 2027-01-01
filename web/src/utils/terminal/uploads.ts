import { t } from '../../plugins/i18n.ts'
import { errorMessage } from '../../composables/notify.ts'
import { transferError } from '../../api/transfer-error.ts'
import {
  MAX_PASTE_PARTS,
  MAX_TERMINAL_PASTE_BYTES,
  MAX_UPLOAD_FILES,
  filePasteParts,
  noteContentPaste,
  renderPasteSegments,
  type PastePart,
} from '../../../../shared/paste.ts'

/** What a card shows of its queue. */
export interface TerminalUploadState {
  /** The current step's file name; empty for text. */
  name: string
  state: 'waiting' | 'uploading' | 'pasting' | 'failed'
  /** Bytes of the file sent so far, and its size; 0 when nothing is being sent. */
  transferred: number
  total: number
  error?: string
  /** Steps waiting behind this one. */
  queued?: number
  /** Why steps given meanwhile were not taken. */
  rejected?: string
  /** A failed step the user can retry or skip. */
  retryable?: boolean
}

/** One file to put into the window's inbox and paste the path of. */
export interface UploadFileSource {
  name: string
  size: number
  /** Local bytes; without them the server sends a stored asset. */
  file?: File
  assetId?: string
  format: 'path' | 'markdown'
  label?: string
  image?: boolean
}
export type UploadStep = ({ kind: 'file' } & UploadFileSource) | { kind: 'text'; text: string }

interface StepResult {
  path?: string
  error?: string
  group?: Group
  /** The terminal keeps focus when this step belongs to a composer send. */
  focus: boolean
}
type Step = UploadStep & StepResult
interface Group {
  remaining: number
  done(complete: boolean): void
  settled?: boolean
}

interface UploadOptions {
  /** `unavailable` when the window will take nothing; `waiting` while the link is down. */
  readiness(): 'ready' | 'waiting' | 'unavailable'
  unavailableReason(): string
  focus(): void
  /** Sends local bytes into the window's inbox and returns the path they landed at. */
  uploadFile(file: File, signal: AbortSignal, loaded: (bytes: number) => void): Promise<string>
  /** Sends a stored attachment into the window's inbox and returns its path. */
  uploadAsset(assetId: string, signal: AbortSignal): Promise<string>
  /** Pastes text into the open window; `file` marks an uploaded file's path. */
  paste(text: string, file: boolean, signal: AbortSignal): Promise<void>
  changed(state: TerminalUploadState | undefined): void
}

const FAILURE_SHOWN_MS = 6000

const encoder = new TextEncoder()
const sizeOf = (text: string) => encoder.encode(text).length

/** Bookkeeping for the steps a card shows. */
function stepOf(step: UploadStep, focus: boolean): Step {
  return { ...step, focus }
}
function settle(group: Group | undefined, complete: boolean) {
  if (!group || group.settled) return
  group.settled = true
  group.done(complete)
}

/** Files and text from a paste's parts: each string is a text step, each file a file step. */
export function pasteSteps(files: readonly File[], parts: readonly PastePart[]): UploadStep[] {
  const steps: UploadStep[] = []
  for (const part of parts) {
    if (typeof part === 'string') {
      if (part) steps.push({ kind: 'text', text: part })
      continue
    }
    const file = files[part.file]
    if (!file) continue
    steps.push({
      kind: 'file',
      file,
      name: file.name,
      size: file.size,
      format: part.format,
      label: part.label,
      image: part.image,
    })
  }
  return steps
}

/** Dropped or picked files without surrounding text. */
export function fileSteps(files: readonly File[]): UploadStep[] {
  return pasteSteps(files, filePasteParts(files.length))
}

/** A composer section: its text and attachments, with the names and sizes the draft holds. */
export function composerSteps(
  content: string,
  attachments: readonly { id: string; filename: string; size: number }[],
): UploadStep[] {
  const { files, parts } = noteContentPaste(content)
  const steps: UploadStep[] = []
  for (const part of parts) {
    if (typeof part === 'string') {
      if (part) steps.push({ kind: 'text', text: part })
      continue
    }
    const id = files[part.file]!
    const attachment = attachments.find((item) => item.id === id)
    steps.push({
      kind: 'file',
      assetId: id,
      name: attachment?.filename ?? id,
      size: attachment?.size ?? 0,
      format: 'path',
    })
  }
  return steps
}

/**
 * The text and files on their way into one window, whichever card shows it. The steps run one
 * at a time, only while the terminal is connected; each step is an upload and a paste or a plain
 * paste. A failed step waits for Retry or Skip, and nothing is ever sent twice by the queue.
 */
export class TerminalUploads {
  private steps: Step[] = []
  private phase: 'waiting' | 'uploading' | 'pasting' = 'waiting'
  private transferred = 0
  private total = 0
  private request?: AbortController
  private running = false
  private rejected?: string
  private outcome?: TerminalUploadState
  private dismissal?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: UploadOptions) {
    this.options = options
  }

  get hasPending() {
    return this.steps.length > 0
  }
  /** A file is being sent from this browser, sharing the way up with the terminal. */
  get transferring() {
    return this.phase === 'uploading' && !!this.request
  }

  /** Tells the card what to show now. */
  private publish() {
    if (this.steps.length === 0) {
      const rejected = this.rejected
      this.outcome = rejected
        ? { name: '', state: 'failed', transferred: 0, total: 0, error: rejected }
        : undefined
      this.options.changed(this.outcome)
      if (rejected) this.showRejection()
      return
    }
    const step = this.steps[0]!
    const failed = step.error
    this.options.changed({
      name: step.kind === 'file' ? step.name : '',
      state: failed ? 'failed' : this.phase,
      transferred: failed ? 0 : this.transferred,
      total: failed ? 0 : this.total,
      error: failed,
      queued: this.steps.length - 1,
      rejected: this.rejected,
      retryable: !!failed,
    })
  }
  /** Keeps a rejection in view for a moment once nothing else is in the queue. */
  private showRejection() {
    clearTimeout(this.dismissal)
    if (!this.rejected || this.steps.length) return
    this.dismissal = setTimeout(() => {
      this.rejected = undefined
      this.publish()
    }, FAILURE_SHOWN_MS)
  }

  /** Says why files or text were not taken. */
  reject(error: string) {
    this.rejected = error
    this.publish()
    clearTimeout(this.dismissal)
    this.showRejection()
  }

  /** Queues steps; `done(false)` when they were cancelled or dropped, `done(true)` when they drained. */
  enqueue(steps: UploadStep[], done?: (complete: boolean) => void, focus = true) {
    if (!steps.length) return done?.(true)
    const error = this.check(steps)
    if (error) {
      this.reject(error)
      return done?.(false)
    }
    if (this.options.readiness() === 'unavailable') {
      this.reject(this.options.unavailableReason())
      return done?.(false)
    }
    clearTimeout(this.dismissal)
    this.rejected = undefined
    this.outcome = undefined
    const group: Group | undefined = done ? { remaining: steps.length, done } : undefined
    for (const step of steps) this.steps.push({ ...stepOf(step, focus), group })
    this.publish()
    this.next()
  }

  private check(steps: readonly UploadStep[]): string | undefined {
    let files = 0
    for (const step of steps) {
      if (step.kind === 'file') {
        files++
        if (step.file?.webkitRelativePath) return t('terminal.upload.foldersUnsupported')
      } else if (sizeOf(step.text) > MAX_TERMINAL_PASTE_BYTES) {
        return t('terminal.richPaste.tooLarge')
      }
    }
    if (files > MAX_UPLOAD_FILES || steps.length > MAX_PASTE_PARTS)
      return t('terminal.richPaste.tooLarge')
    return undefined
  }

  /** Begins the next step if none is under way and the terminal is ready for it. */
  next() {
    if (this.running) return
    const step = this.steps[0]
    if (!step || step.error) return
    const readiness = this.options.readiness()
    if (readiness === 'unavailable') return this.invalidate(this.options.unavailableReason())
    if (readiness === 'waiting') {
      // Publishing asks the queue again, so only a change may publish.
      if (this.phase === 'waiting' && !this.transferred && !this.total) return
      this.phase = 'waiting'
      this.transferred = 0
      this.total = 0
      this.publish()
      return
    }
    void this.run(step)
  }

  private progress(controller: AbortController, loaded: number) {
    if (this.request !== controller) return
    this.transferred = loaded
    this.publish()
  }

  private async run(step: Step) {
    const controller = new AbortController()
    this.request = controller
    this.running = true
    const { signal } = controller
    if (step.focus) this.options.focus()
    try {
      let text: string, file: boolean
      if (step.kind === 'file') {
        if (!step.path) {
          this.phase = 'uploading'
          this.transferred = 0
          this.total = step.file ? step.file.size : 0
          this.publish()
          step.path = step.file
            ? await this.options.uploadFile(step.file, signal, (loaded) =>
                this.progress(controller, loaded),
              )
            : await this.options.uploadAsset(step.assetId!, signal)
          if (this.request !== controller) return
          if (this.options.readiness() !== 'ready') {
            // The link went down during the upload: pause before pasting, keeping the path.
            this.running = false
            this.request = undefined
            this.next()
            return
          }
        }
        this.phase = 'pasting'
        this.transferred = 0
        this.total = 0
        this.publish()
        text = renderPasteSegments(
          [{ file: 0, format: step.format, label: step.label, image: step.image }],
          [step.path],
        )[0]!.text
        file = true
      } else {
        this.phase = 'pasting'
        this.transferred = 0
        this.total = 0
        this.publish()
        text = step.text
        file = false
      }
      await this.options.paste(text, file, signal)
      if (this.request !== controller) return
      this.running = false
      this.request = undefined
      this.steps.shift()
      if (step.group && --step.group.remaining === 0) settle(step.group, true)
      this.rejected = undefined
      this.publish()
      this.next()
    } catch (error) {
      if (this.request !== controller) return
      this.running = false
      this.request = undefined
      if (signal.aborted) return
      this.fail(step, error)
    }
  }

  private fail(step: Step, error: unknown) {
    const readiness = this.options.readiness()
    // A link that went down under the request waits for its return instead of failing.
    if (readiness === 'unavailable') return this.invalidate(this.options.unavailableReason())
    if (readiness === 'waiting') {
      this.next()
      return
    }
    step.error = transferError(errorMessage(error))
    this.publish()
  }

  /** Repeats only the failed part of the failed step. */
  retry() {
    const step = this.steps[0]
    if (!step?.error) return
    step.error = undefined
    this.publish()
    this.next()
  }

  /** Drops the failed step and moves on to the next one. */
  skip() {
    const step = this.steps[0]
    if (!step?.error) return
    this.steps.shift()
    if (step.group && --step.group.remaining === 0) settle(step.group, true)
    this.publish()
    this.next()
  }

  /** Drops the queue for a window that will not take it. */
  invalidate(error: string) {
    if (!this.steps.length) return
    this.drop(error)
  }
  private drop(error: string) {
    this.abort()
    const steps = this.steps
    this.steps = []
    const groups = new Set(steps.map((step) => step.group))
    for (const group of groups) settle(group, false)
    this.rejected = error
    this.publish()
    this.showRejection()
  }
  private abort() {
    const request = this.request
    this.request = undefined
    this.running = false
    request?.abort()
  }

  /** Cancels everything in the queue, or dismisses what was left behind. */
  cancel() {
    if (!this.steps.length) {
      clearTimeout(this.dismissal)
      this.rejected = undefined
      this.outcome = undefined
      this.publish()
      return
    }
    const steps = this.steps
    this.steps = []
    this.abort()
    const groups = new Set(steps.map((step) => step.group))
    for (const group of groups) settle(group, false)
    this.rejected = undefined
    this.publish()
  }

  /** Forgets the queue and its outcome. */
  clear() {
    clearTimeout(this.dismissal)
    this.dismissal = undefined
    const steps = this.steps
    this.steps = []
    this.abort()
    for (const group of new Set(steps.map((step) => step.group))) settle(group, false)
    this.rejected = undefined
    this.outcome = undefined
    this.publish()
  }
}
