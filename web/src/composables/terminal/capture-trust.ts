import { reactive, watch } from 'vue'
import { apiRevision } from '../../api/api.ts'

/** The page approved in each window, until the page reloads or the session ends. */
const approvals = reactive(new Map<string, string>())
watch(apiRevision, () => approvals.clear(), { flush: 'sync' })

export const captureTrusted = (terminalId: string, id: string) => approvals.get(terminalId) === id
export function trustCapture(terminalId: string, id: string) {
  approvals.set(terminalId, id)
}
export function forgetCaptureTrust(terminalId: string) {
  approvals.delete(terminalId)
}
