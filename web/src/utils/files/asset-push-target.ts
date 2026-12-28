// Decides where an Asset push notice opens: in its own terminal's Assets drop-down while that
// terminal is maximized or focused, else on the global Assets page.

export interface AssetPushContext {
  assetsEnabled: boolean
  notice: { terminalId?: string; assetId?: string }
  /** Terminals by id. */
  maximizedTerminal?: string
  selectedTerminal?: string
  maximizedCard: boolean
  featurePageOpen: boolean
  mobile: boolean
  layoutEditing: boolean
  panelOpen: boolean
  canvasHasTerminal: boolean
  terminalCanShowAssets: boolean
}

export type AssetPushAction =
  | { kind: 'ignore' }
  | {
      kind: 'terminal-dropdown'
      mode: 'maximized' | 'canvas'
      terminalId: string
      assetId: string
    }
  | { kind: 'global-page'; assetId: string }

export function resolveAssetPushAction(context: AssetPushContext): AssetPushAction {
  const { assetId, terminalId } = context.notice
  if (!context.assetsEnabled || !assetId) return { kind: 'ignore' }
  if (terminalId && context.terminalCanShowAssets) {
    if (context.maximizedTerminal === terminalId)
      return { kind: 'terminal-dropdown', mode: 'maximized', terminalId, assetId }
    if (
      context.selectedTerminal === terminalId &&
      context.canvasHasTerminal &&
      !context.maximizedTerminal &&
      !context.maximizedCard &&
      !context.featurePageOpen &&
      !context.mobile &&
      !context.layoutEditing &&
      !context.panelOpen
    )
      return { kind: 'terminal-dropdown', mode: 'canvas', terminalId, assetId }
  }
  return { kind: 'global-page', assetId }
}
