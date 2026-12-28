import { effectScope, shallowReactive, type Ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { apiContext, apiUrl } from '../../api/api.ts'
import { discardFrames } from '../files/retained-frame.ts'
import { forgetCaptureTrust } from './capture-trust.ts'
import { captureUrl } from '../../utils/terminal/capture-url.ts'
import type { CaptureDescriptor } from '../../../../shared/capture.ts'

/** Whether a capture exists is shared server state; showing it is local to this browser. */
export interface CapturedApp extends Omit<CaptureDescriptor, 'path' | 'terminalId'> {
  url: string
  visible: boolean
}
interface Capture extends Omit<CapturedApp, 'visible'> {
  viewKey: string
  hidden: Ref<string | null>
  dispose(): void
}
const captures = shallowReactive(new Map<string, Capture>())
const viewPrefix = (instance: string) => `canvas:capture-view:${instance}:`

export function capturedApp(terminalId: string): CapturedApp | undefined {
  const capture = captures.get(terminalId)
  if (!capture) return
  const { hidden, viewKey: _, dispose: __, ...app } = capture
  return { ...app, visible: hidden.value !== capture.id }
}
export function setCaptureVisible(terminalId: string, visible: boolean) {
  const capture = captures.get(terminalId)
  if (capture) capture.hidden.value = visible ? null : capture.id
}
function forget(entry: string) {
  const capture = captures.get(entry)
  if (!capture) return
  // Another page may already have saved a newer capture for the same window.
  try {
    if (localStorage.getItem(capture.viewKey) === capture.id)
      localStorage.removeItem(capture.viewKey)
  } catch {
    /* Optional cleanup. */
  }
  capture.dispose()
  captures.delete(entry)
  discardFrames(`capture:${capture.id}`)
}
interface CaptureMessage {
  id: string
  path: string
  title: string
  preview: unknown
}
function captureMessage(value: unknown, terminalId: string): CaptureMessage | undefined {
  if (!value || typeof value !== 'object') return
  const current = value as Record<string, unknown>
  if (
    typeof current.id !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/u.test(current.id) ||
    typeof current.path !== 'string' ||
    typeof current.title !== 'string' ||
    current.terminalId !== terminalId
  )
    return
  return { id: current.id, path: current.path, title: current.title, preview: current.preview }
}
function forgetView(entry: string) {
  forgetCaptureTrust(entry)
  if (captures.has(entry)) return forget(entry)
  try {
    localStorage.removeItem(viewPrefix(apiContext().id) + entry)
  } catch {
    /* Optional cleanup. */
  }
}
function captureView(previous: Capture | undefined, id: string, entry: string) {
  if (previous?.id === id)
    return { viewKey: previous.viewKey, hidden: previous.hidden, dispose: previous.dispose }
  // At most one saved value per native window, not one key per random lease.
  // The scope belongs to the live capture and ends with it, not a card mount.
  const scope = effectScope(true),
    viewKey = viewPrefix(apiContext().id) + entry,
    hidden = scope.run(() =>
      useLocalStorage<string | null>(viewKey, null, {
        writeDefaults: false,
        listenToStorageChanges: false,
        flush: 'sync',
        onError() {},
      }),
    )!
  return { viewKey, hidden, dispose: () => scope.stop() }
}
function storeCapture(terminalId: string, current: CaptureMessage) {
  const url = captureUrl(apiUrl(`/api/capture/${current.id}/`), current.path)
  if (!url) return
  const entry = terminalId,
    previous = captures.get(entry)
  if (
    previous?.id === current.id &&
    previous.url === url.href &&
    previous.title === current.title &&
    previous.preview === current.preview
  )
    return
  if (previous && previous.id !== current.id) {
    forgetCaptureTrust(terminalId)
    forget(entry)
  }
  captures.set(entry, {
    id: current.id,
    url: url.href,
    title: current.title.slice(0, 120),
    ...captureView(previous, current.id, entry),
    ...(current.preview === 'static' ? { preview: 'static' } : {}),
  })
}
export function receiveCapture(terminalId: string, message: Record<string, unknown>): boolean {
  if (message.type !== 'capture') return false
  if (message.capture === null) {
    forgetView(terminalId)
    return true
  }
  const current = captureMessage(message.capture, terminalId)
  if (!current) return true
  try {
    storeCapture(terminalId, current)
  } catch {
    /* Invalid capture messages never become iframe addresses. */
  }
  return true
}
/** Account or instance changes end every session-scoped frame, including PDF viewers. */
export function clearCaptures() {
  for (const capture of captures.values()) capture.dispose()
  captures.clear()
  discardFrames()
}
export function removeCaptures(terminalId: string) {
  forgetCaptureTrust(terminalId)
  forget(terminalId)
}
export function pruneCaptureViews(instance: string, ids: ReadonlySet<string>, storage?: Storage) {
  try {
    storage ||= localStorage
    const prefix = viewPrefix(instance)
    for (let index = storage.length - 1; index >= 0; index--) {
      const entry = storage.key(index)
      if (!entry?.startsWith(prefix)) continue
      if (!ids.has(entry.slice(prefix.length))) storage.removeItem(entry)
    }
  } catch {
    /* A connection outage must not prevent local presentation. */
  }
}
