import { t } from '../../plugins/i18n.ts'
import { errorMessage } from '../../composables/notify.ts'
import { transferError } from '../../api/transfer-error.ts'
import {
  filePasteParts,
  noteContentPaste,
  pasteTooLarge,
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

type Step = UploadStep & {
  focus: boolean
  /** The inbox path once uploaded, so a retry pastes without uploading again. */
  path?: string
  error?: string
  group?: Group
}
/** A batch's steps; `done` hears `true` when all drained or `false` when cancelled or dropped. */
interface Group {
  remaining: number
  done(complete: boolean): void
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

function settle(group: Group | undefined, complete: boolean) {
  group?.done(complete)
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

const stateKeys = [
  'name',
  'state',
  'transferred',
  'total',
  'error',
  'queued',
  'rejected',
  'retryable',
] as const
function sameState(
  a: TerminalUploadState | undefined,
  b: TerminalUploadState | undefined,
): boolean {
  if (!a || !b) return a === b
  return stateKeys.every((key) => a[key] === b[key])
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
  /** The running step's request; its presence means a step is under way. */
  private request?: AbortController
  private rejected?: string
  private dismissal?: ReturnType<typeof setTimeout>
  /** What the card was told last, so an unchanged state is not reported again. */
  private shown?: TerminalUploadState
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

  /** The current step, or why nothing was queued. */
  private state(): TerminalUploadState | undefined {
    const step = this.steps[0]
    if (!step)
      return this.rejected
        ? {
            name: '',
            state: 'failed',
            transferred: 0,
            total: 0,
            error: this.rejected,
          }
        : undefined
    const failed = !!step.error
    return {
      name: step.kind === 'file' ? step.name : '',
      state: failed ? 'failed' : this.phase,
      transferred: failed ? 0 : this.transferred,
      total: failed ? 0 : this.total,
      error: failed ? step.error : undefined,
      queued: this.steps.length - 1,
      rejected: this.rejected,
      retryable: failed,
    }
  }

  /** Tells the card what to show now. */
  private publish() {
    const next = this.state()
    if (sameState(this.shown, next)) return
    this.shown = next
    this.options.changed(next)
  }

  /** Says why files or text were not taken, and lets the notice fade once nothing is queued. */
  reject(error: string) {
    this.rejected = error
    this.publish()
    this.dismiss()
  }
  private dismiss() {
    clearTimeout(this.dismissal)
    this.dismissal = undefined
    if (!this.rejected || this.steps.length) return
    this.dismissal = setTimeout(() => {
      this.rejected = undefined
      this.publish()
    }, FAILURE_SHOWN_MS)
  }

  /** Queues steps; `done(false)` when they were cancelled or dropped, `done(true)` when drained. */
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
    this.dismissal = undefined
    this.rejected = undefined
    const group: Group | undefined = done ? { remaining: steps.length, done } : undefined
    for (const step of steps) this.steps.push({ ...step, focus, group })
    this.publish()
    this.next()
  }

  private check(steps: readonly UploadStep[]): string | undefined {
    for (const step of steps)
      if (step.kind === 'file' && step.file?.webkitRelativePath)
        return t('terminal.upload.foldersUnsupported')
    // Count the queued steps too, so a long queue cannot exceed one paste's limits.
    let files = 0
    const parts: PastePart[] = []
    for (const step of [...this.steps, ...steps]) {
      if (step.kind === 'file') {
        files++
        parts.push({ file: 0, format: 'path' })
      } else parts.push(step.text)
    }
    return pasteTooLarge(files, parts) ? t('terminal.richPaste.tooLarge') : undefined
  }

  /** Begins the next step if none is under way and the terminal is ready for it. */
  next() {
    if (this.request) return
    const step = this.steps[0]
    if (!step || step.error) return
    const readiness = this.options.readiness()
    if (readiness === 'unavailable') return this.invalidate(this.options.unavailableReason())
    if (readiness === 'waiting') {
      this.phase = 'waiting'
      this.transferred = 0
      this.total = 0
      this.publish()
      return
    }
    void this.run(step)
  }

  private async run(step: Step) {
    const controller = new AbortController()
    this.request = controller
    const { signal } = controller
    if (step.focus) this.options.focus()
    try {
      if (step.kind === 'file' && !step.path) {
        this.phase = 'uploading'
        this.transferred = 0
        this.total = step.file ? step.file.size : 0
        this.publish()
        step.path = step.file
          ? await this.options.uploadFile(step.file, signal, (loaded) => {
              if (this.request !== controller) return
              this.transferred = loaded
              this.publish()
            })
          : await this.options.uploadAsset(step.assetId!, signal)
        if (this.request !== controller) return
        if (this.options.readiness() !== 'ready') {
          // The file is in the inbox; the link went down before its path was pasted.
          this.request = undefined
          this.next()
          return
        }
      }
      this.phase = 'pasting'
      this.transferred = 0
      this.total = 0
      this.publish()
      let text: string
      if (step.kind === 'file')
        text = renderPasteSegments(
          [{ file: 0, format: step.format, label: step.label, image: step.image }],
          [step.path!],
        )[0]!.text
      else text = step.text
      await this.options.paste(text, step.kind === 'file', signal)
      if (this.request !== controller) return
      this.request = undefined
      this.steps.shift()
      if (step.group && --step.group.remaining === 0) settle(step.group, true)
      this.rejected = undefined
      this.publish()
      this.next()
    } catch (error) {
      if (this.request !== controller) return
      this.request = undefined
      if (signal.aborted) return
      this.fail(step, error)
    }
  }

  private fail(step: Step, error: unknown) {
    const readiness = this.options.readiness()
    // A link that went down under the request waits for its return instead of failing.
    if (readiness === 'unavailable') return this.invalidate(this.options.unavailableReason())
    if (readiness === 'waiting') return this.next()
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
    this.dismiss()
    this.next()
  }

  /** Drops the queue for a window that will not take it. */
  invalidate(error: string) {
    if (this.steps.length) this.drop(error)
  }

  /** Cancels everything in the queue and dismisses whatever was shown. */
  cancel() {
    this.drop(undefined)
  }

  private drop(error: string | undefined) {
    this.abort()
    const steps = this.steps
    this.steps = []
    for (const group of new Set(steps.map((step) => step.group))) settle(group, false)
    clearTimeout(this.dismissal)
    this.dismissal = undefined
    this.rejected = error
    this.publish()
    this.dismiss()
  }

  private abort() {
    const request = this.request
    this.request = undefined
    request?.abort()
  }
}
