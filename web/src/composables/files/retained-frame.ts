import { onBeforeUnmount, watch, type Ref } from 'vue'
import { useMobileLayout } from '../mobile-layout.ts'
import { bindDocumentInput } from './document-input.ts'

/** Retain an iframe within one document. A new window needs its own browsing context.
 * `moveBefore` keeps the frame's document alive while it changes parent; browsers
 * without it reload the frame, as an ordinary remount would. */
interface RetainedFrame {
  key: string
  src: string
  attributes: Record<string, string>
  /** Runs once, when the frame is made, for what lives as long as it does; what it returns runs
   * when the frame is dropped. */
  attach?(frame: HTMLIFrameElement): () => void
}
interface Entry {
  frame: HTMLIFrameElement
  owner?: symbol
  timer?: ReturnType<typeof setTimeout>
  detach?: () => void
}
const frames = new Map<string, Entry>()
const PARKED_MS = 5 * 60_000
let parking: HTMLElement | undefined

function park() {
  if (parking?.isConnected) return parking
  parking = document.createElement('div')
  parking.setAttribute('aria-hidden', 'true')
  parking.inert = true
  parking.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none;visibility:hidden'
  document.body.append(parking)
  return parking
}
function move(parent: Element, frame: HTMLIFrameElement) {
  const atomic = (parent as Element & { moveBefore?: (node: Node, child: Node | null) => void })
    .moveBefore
  if (atomic && frame.isConnected && parent.isConnected) atomic.call(parent, frame, null)
  else parent.append(frame)
}
function destroy(key: string) {
  const entry = frames.get(key)
  if (!entry) return
  clearTimeout(entry.timer)
  entry.frame.remove()
  frames.delete(key)
  entry.detach?.()
}

export function useRetainedFrame(
  host: Readonly<Ref<HTMLElement | null | undefined>>,
  spec: () => RetainedFrame | undefined,
) {
  const owner = Symbol('frame owner')
  const touch = useMobileLayout()
  let releaseInput: (() => void) | undefined
  let current: string | undefined
  const release = () => {
    releaseInput?.()
    releaseInput = undefined
    const entry = current === undefined ? undefined : frames.get(current)
    if (entry?.owner === owner && entry.frame.ownerDocument !== document) {
      // Only the workspace can park frames after their card goes away.
      destroy(current!)
    } else if (entry?.owner === owner) {
      const rect = entry.frame.getBoundingClientRect()
      // Parked frames keep their last size so the page inside does not reflow.
      if (rect.width && rect.height) {
        entry.frame.style.width = `${rect.width}px`
        entry.frame.style.height = `${rect.height}px`
      }
      entry.owner = undefined
      move(park(), entry.frame)
      const key = current!
      entry.timer = setTimeout(() => destroy(key), PARKED_MS)
    }
    current = undefined
  }
  watch(
    [host, spec],
    ([element, value]) => {
      if (!element || !value) {
        release()
        return
      }
      if (current !== value.key) release()
      const page = element.ownerDocument
      let entry = frames.get(value.key)
      if (entry && entry.frame.ownerDocument !== page) {
        destroy(value.key)
        entry = undefined
      }
      if (!entry) {
        const frame = page.createElement('iframe')
        entry = { frame, detach: value.attach?.(frame) }
        frame.src = value.src
        frames.set(value.key, entry)
      }
      clearTimeout(entry.timer)
      entry.timer = undefined
      releaseInput ??= bindDocumentInput(entry.frame, touch)
      for (const [name, attribute] of Object.entries(value.attributes))
        entry.frame.setAttribute(name, attribute)
      entry.frame.style.width = ''
      entry.frame.style.height = ''
      entry.owner = owner
      current = value.key
      if (entry.frame.parentElement !== element) move(element, entry.frame)
    },
    { immediate: true, flush: 'post' },
  )
  onBeforeUnmount(release)
}

/** Reloads one retained frame in place, e.g. when the app it shows has new code. */
export function reloadFrame(key: string): boolean {
  const entry = frames.get(key)
  if (!entry?.frame.contentWindow) return false
  try {
    entry.frame.contentWindow.location.reload()
  } catch {
    entry.frame.src = entry.frame.src
  }
  return true
}

/** Drops retained frames whose key starts with a prefix, e.g. an ended capture or a signed-out instance. */
export function discardFrames(prefix = '') {
  for (const key of [...frames.keys()]) if (key.startsWith(prefix)) destroy(key)
}
