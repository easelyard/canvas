import type { Component } from 'vue'
import { useOverlay } from '@nuxt/ui/composables/useOverlay'
import ActionDialog from '../../components/ActionDialog.vue'
import AddWindowsDialog from '../../components/workspace/AddWindowsDialog.vue'
import CanvasNameDialog from '../../components/workspace/CanvasNameDialog.vue'
import ConnectionDialog from '../../components/workspace/ConnectionDialog.vue'
import AssetDetailsDialog from '../../components/files/AssetDetailsDialog.vue'
import AssetOwnerDialog from '../../components/files/AssetOwnerDialog.vue'
import type { Canvas, Connection } from '../../api/types'
import type { AssetView } from '../../../../shared/assets'
import { t } from '../../plugins/i18n'

/** Open a dialog that answers a question; resolves with what it closed with. */
function ask<T>(component: Component, props: object): Promise<T | undefined> {
  return useOverlay().create(component, { destroyOnClose: true }).open(props) as Promise<
    T | undefined
  >
}

export interface ActionRequest {
  title: string
  description?: string
  /** With a label the dialog asks for one name; without, it only confirms. */
  label?: string
  optional?: boolean
  value?: string
  danger?: boolean
  button: string
  submit(value: string): Promise<unknown>
  /** A second way to go on, beside the first: discarding where the first saves, say. */
  alternative?: { button: string; danger?: boolean; submit(): Promise<unknown> }
}
/** Confirm an action, optionally naming its result. Resolves true once it has been done. */
export const confirmAction = (request: ActionRequest) => ask<boolean>(ActionDialog, request)
/** Asks before files take paths an Asset already has; resolves whether to keep them as new versions. */
export const confirmAssetReplace = async (paths: readonly string[]) =>
  !!(await confirmAction({
    title: t('assets.replaceTitle'),
    description: t('assets.replaceDescription', { paths: paths.join(', ') }),
    button: t('assets.replace'),
    submit: async () => {},
  }))
/** Name a new canvas or rename one. Resolves with the id of a canvas it created. */
export const editCanvasName = (canvas?: Canvas) => ask<string>(CanvasNameDialog, { canvas })
export const editConnection = (
  connection?: Connection,
  options?: { addRuntimeOnOpen?: boolean; runtimeId?: string },
) => ask<boolean>(ConnectionDialog, { connection, ...options })
/** The CLI appends its API paths to this instance base, including any proxy prefix. */
export function tokenUrl(base: string, token: string) {
  const url = new URL(base)
  url.searchParams.set('token', token)
  return url.href
}
export const showPairing = (pairingUrl: string) => ask<boolean>(ConnectionDialog, { pairingUrl })
/** Choose the terminal an Asset belongs to. Resolves true once it changed. */
export const editAssetOwner = (asset: AssetView) => ask<boolean>(AssetOwnerDialog, { asset })
/** Name an Asset and say what it is. Resolves true once it changed. */
export const editAssetDetails = (asset: AssetView) => ask<boolean>(AssetDetailsDialog, { asset })
/** Choose windows for the canvas being shown. Resolves with that canvas's id. */
export const addWindows = (request: { canvas: Canvas }) => ask<string>(AddWindowsDialog, request)
