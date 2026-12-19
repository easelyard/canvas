import { useSessionStorage } from '@vueuse/core'
import { apiContext } from '../../api/api.ts'

/** One approval per native window; it survives reload only in this browser tab. */
const approvals = useSessionStorage<Record<string, string>>(
  'canvas:capture-trust',
  {},
  { writeDefaults: false },
)
const key = (terminalId: string) => `${apiContext().id}:${terminalId}`
export const captureTrusted = (terminalId: string, id: string) =>
  approvals.value[key(terminalId)] === id
export function trustCapture(terminalId: string, id: string) {
  approvals.value = { ...approvals.value, [key(terminalId)]: id }
}
export function forgetCaptureTrust(terminalId: string) {
  const current = key(terminalId)
  if (!(current in approvals.value)) return
  const next = { ...approvals.value }
  delete next[current]
  approvals.value = next
}
export function clearCaptureTrust() {
  approvals.value = {}
}
