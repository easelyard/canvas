// Decides where opening an Asset push notice goes: into the associated terminal's own Assets
// drop-down when that terminal is already maximized or focused, or into the global Assets page
// after leaving any unrelated maximized overlay that would otherwise cover it.

export interface AssetPushWindow {
  runtimeId: string
  windowId: string
}

export interface AssetPushContext {
  assetsEnabled: boolean
  notice: { runtimeId?: string; windowId?: string; assetId?: string }
  maximizedTerminal?: AssetPushWindow | null
  maximizedCard: boolean
  selectedTerminal?: AssetPushWindow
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
      runtimeId: string
      windowId: string
      assetId: string
    }
  | { kind: 'global-page'; unmaximize: boolean; assetId: string }

const sameWindow = (left: AssetPushWindow, right: AssetPushWindow) =>
  left.runtimeId === right.runtimeId && left.windowId === right.windowId

export function resolveAssetPushAction(context: AssetPushContext): AssetPushAction {
  const { assetId, runtimeId, windowId } = context.notice
  if (!context.assetsEnabled || !assetId) return { kind: 'ignore' }
  const target = runtimeId && windowId ? { runtimeId, windowId } : undefined

  if (context.maximizedTerminal) {
    if (target && sameWindow(context.maximizedTerminal, target) && context.terminalCanShowAssets)
      return { kind: 'terminal-dropdown', mode: 'maximized', ...target, assetId }
    return { kind: 'global-page', unmaximize: true, assetId }
  }
  if (context.maximizedCard) return { kind: 'global-page', unmaximize: true, assetId }

  if (
    target &&
    !context.featurePageOpen &&
    !context.mobile &&
    !context.layoutEditing &&
    !context.panelOpen &&
    context.selectedTerminal &&
    sameWindow(context.selectedTerminal, target) &&
    context.canvasHasTerminal &&
    context.terminalCanShowAssets
  )
    return { kind: 'terminal-dropdown', mode: 'canvas', ...target, assetId }

  return { kind: 'global-page', unmaximize: false, assetId }
}
