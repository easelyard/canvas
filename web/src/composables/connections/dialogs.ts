import ConnectionDialog from '../../components/connections/ConnectionDialog.vue'
import type { Connection } from '../../api/types.ts'
import { ask } from '../dialogs.ts'

export const editConnection = (
  connection?: Connection,
  options?: { addRuntimeOnOpen?: boolean; runtimeId?: string },
) => ask<boolean>(ConnectionDialog, { connection, ...options })
export const pairingLink = (base: string, code: string) => new URL(`#pair=${code}`, base).href
export const showPairing = (pairingUrl: string) => ask<boolean>(ConnectionDialog, { pairingUrl })
