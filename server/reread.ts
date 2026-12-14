import { readMark, type ReadMark } from './sequence.ts'

const COLLAPSE_MS = 100
/**
 * Announced changes are read at most this often. An agent at work retitles its pane about ten
 * times a second, and every read that finds news goes to every browser.
 */
const SPACING_MS = 1000

/**
 * Reads again after changes are announced: a burst is one read, reads never overlap, a change
 * announced during a read is followed by another, and changes that keep coming are read once a
 * second. The first failure ends it.
 */
export class Reread implements Disposable {
  private timer?: ReturnType<typeof setTimeout>
  private reading = false
  private changed = false
  private closed = false
  private began = -Infinity
  /** `read` is when the read began: it holds whatever changed before then. */
  private readonly read
  private readonly failed

  constructor(read: (read: ReadMark) => Promise<void>, failed: (error: Error) => void) {
    this.read = read
    this.failed = failed
  }
  /** Something changed. */
  schedule(delay = COLLAPSE_MS) {
    if (this.closed) return
    this.changed = true
    if (this.timer || this.reading) return
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        void this.now()
      },
      Math.max(delay, this.began + SPACING_MS - performance.now()),
    )
    this.timer.unref()
  }
  /** What was known may be wrong: read without waiting for more. */
  async now() {
    if (this.closed) return
    if (this.reading) {
      this.changed = true
      return
    }
    clearTimeout(this.timer)
    this.timer = undefined
    this.reading = true
    this.changed = false
    this.began = performance.now()
    try {
      await this.read(readMark())
    } catch (error) {
      if (!this.closed) this.failed(error instanceof Error ? error : new Error('Read failed'))
      return
    } finally {
      this.reading = false
    }
    if (this.changed) this.schedule()
  }
  [Symbol.dispose]() {
    this.closed = true
    clearTimeout(this.timer)
  }
}
