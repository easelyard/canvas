import { api, apiContext, segment, write } from '../../api/api.ts'
import type { Connection, Runtime } from '../../api/types.ts'
import ConnectionDialog from '../../components/connections/ConnectionDialog.vue'
import PairingDialog from '../../components/connections/PairingDialog.vue'
import { t } from '../../plugins/i18n.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { notify } from '../notify.ts'
import { pairingLink } from '../../utils/connections/connection-display.ts'
import { ask, confirmAction } from '../dialogs.ts'

/** Add a connection or edit one, starting at a new runtime or at the one named. */
export const editConnection = (
  connection?: Connection,
  start?: { newRuntime?: boolean; runtimeId?: string },
) => ask(ConnectionDialog, { connection, ...start })

export async function resetPairing(connection: Connection) {
  const context = apiContext()
  let url = ''
  const reset = await confirmAction({
    title: t('app.resetPairingTitle', { name: connection.name }),
    description: t('app.resetPairingDescription'),
    danger: true,
    button: t('app.resetPairing'),
    submit: async () => {
      const path = `/api/connections/${segment(connection.id)}/reset-pairing`
      const { code } = await api<{ code: string }>(path, { method: 'POST' }, context)
      url = pairingLink(context.base, code)
    },
  })
  if (reset) await ask(PairingDialog, { url })
}

export const removeConnection = (connection: Connection) =>
  confirmAction({
    title: t('app.removeNamed', { name: connection.name }),
    description: t('app.removeConnectionDescription'),
    danger: true,
    button: t('app.removeConnection'),
    submit: async () => {
      await write(`/api/connections/${segment(connection.id)}`, 'DELETE')
      await useWorkspaceStore().reload().catch(notify.error)
    },
  })

/** Asks before a runtime goes, whether it is stored or only a row of the connection's dialog. */
export const confirmRuntimeRemoval = (name: string, remove: () => unknown) =>
  confirmAction({
    title: t('app.removeNamed', { name }),
    description: t('app.removeConnectionDescription'),
    danger: true,
    button: t('app.removeRuntime'),
    submit: async () => remove(),
  })

export const removeRuntime = (runtime: Runtime) =>
  confirmRuntimeRemoval(runtime.name, async () => {
    await write(`/api/runtimes/${segment(runtime.id)}`, 'DELETE')
    await useWorkspaceStore().reload().catch(notify.error)
  })
