import { useSessionStorage } from '@vueuse/core'
import { apiContext } from '../../api/api.ts'

/** One approval per native window; it survives reload only in this browser tab. */
const approvals = useSessionStorage<Record<string, string>>(
  'canvas:capture-trust',
  {},
  { writeDefaults: false },
)
const key = (runtimeId: string, windowId: string) => `${apiContext().id}:${runtimeId}/${windowId}`
export const captureTrusted = (runtimeId: string, windowId: string, id: string) =>
  approvals.value[key(runtimeId, windowId)] === id
export function trustCapture(runtimeId: string, windowId: string, id: string) {
  approvals.value = { ...approvals.value, [key(runtimeId, windowId)]: id }
}
export function forgetCaptureTrust(runtimeId: string, windowId: string) {
  const current = key(runtimeId, windowId)
  if (!(current in approvals.value)) return
  const next = { ...approvals.value }
  delete next[current]
  approvals.value = next
}
export function clearCaptureTrust() {
  approvals.value = {}
}
