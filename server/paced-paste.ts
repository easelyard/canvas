// Pastes typed into a window at the pace of the program that reads them. An agent may read a pasted
// file's path on its own time and put a placeholder where it was, so the text after a file waits
// until the screen has changed and stayed quiet. What is typed meanwhile follows the whole paste.
import { bracketedPaste, type PasteSegment } from '../shared/paste.ts'

export const SETTLE_QUIET_MS = 500
const SETTLE_LIMIT_MS = 2_000
/** One paste never holds keyboard input, or its upload request, much longer. */
const PASTE_LIMIT_MS = 10_000

/** The window pasted into. */
interface PasteTarget {
  write(data: string): void
  /** Why nothing may be typed now, if so. */
  refusal(): 'windowClosed' | 'takenOver' | undefined
}

export class PacedPaste {
  private readonly target
  /** The end of what is being typed. */
  private last?: Promise<void>
  private screenChanged?: () => void

  constructor(target: PasteTarget) {
    this.target = target
  }

  /** Types the segments in turn; throws once the window may not be typed into. */
  paste(segments: readonly PasteSegment[]): Promise<void> {
    return this.enqueue(async () => {
      const deadline = Date.now() + PASTE_LIMIT_MS
      for (const [index, { text, file }] of segments.entries()) {
        const refusal = this.target.refusal()
        if (refusal) throw new Error(refusal)
        const last = index === segments.length - 1
        const limit = file && !last ? Math.min(SETTLE_LIMIT_MS, deadline - Date.now()) : 0
        const settled = limit > 0 ? this.settled(limit) : undefined
        // The surface the input router reads always has bracketed paste on.
        this.target.write(bracketedPaste(text))
        await settled
      }
    })
  }

  /** Types keys, after any paste under way, if the window then takes them. */
  type(data: string) {
    if (!this.last) this.target.write(data)
    else
      void this.enqueue(async () => {
        if (!this.target.refusal()) this.target.write(data)
      })
  }

  /** The window's screen changed, or the window closed. */
  output() {
    this.screenChanged?.()
  }

  /** Runs work now, or once what is being typed has ended, however it did. */
  private enqueue(work: () => Promise<void>): Promise<void> {
    const result = this.last ? this.last.then(work) : work()
    const last: Promise<void> = result
      .catch(() => {})
      .then(() => {
        if (this.last === last) this.last = undefined
      })
    this.last = last
    return result
  }

  /** Resolves once the screen has changed and then stayed quiet, or at the limit. */
  private settled(limitMs: number) {
    return new Promise<void>((resolve) => {
      let quiet: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(quiet)
        clearTimeout(limit)
        this.screenChanged = undefined
        resolve()
      }
      const limit = setTimeout(done, limitMs)
      this.screenChanged = () => {
        clearTimeout(quiet)
        if (this.target.refusal()) done()
        else quiet = setTimeout(done, SETTLE_QUIET_MS)
      }
    })
  }
}
