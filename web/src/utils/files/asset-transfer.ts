import type { AssetView } from '../../../../shared/assets'
import { isId } from '../../../../shared/ids'
import { copyText } from '../clipboard'
import { readAsset } from '../../composables/files/assets'
import { activeInstance } from '../../composables/instances/instances'

/** Carries a whole Asset to a terminal, which pastes the command that pulls it. */
export const CANVAS_ASSET_TYPE = 'application/x-canvas-asset'

/** The command a terminal runs to take this Asset. */
export const assetPullCommand = (asset: Pick<AssetView, 'id'>) => `canvas assets pull ${asset.id}`

/**
 * Copies or drags a whole Asset: elsewhere as its pull command, and into a terminal of this Canvas
 * as that command too, never as bytes. Another Canvas refuses it, since its CLI cannot pull it.
 */
export function copyAssetPull(asset: AssetView, data?: DataTransfer | null): boolean {
  readAsset(asset.id, asset.updatedAt)
  const reference = JSON.stringify({ instance: activeInstance.value.id, id: asset.id })
  if (data === undefined) {
    void copyText(assetPullCommand(asset), { [CANVAS_ASSET_TYPE]: reference })
    return true
  }
  if (!data) return false
  data.effectAllowed = 'copy'
  data.setData('text/plain', assetPullCommand(asset))
  data.setData(CANVAS_ASSET_TYPE, reference)
  return true
}

/** The pull command a pasted or dropped Asset stands for, or why it cannot be pasted here. */
export function readAssetPull(
  value: string,
): string | { error: 'assets.otherInstance' } | undefined {
  try {
    const data = JSON.parse(value)
    if (typeof data?.id !== 'string' || !isId('asset', data.id)) return
    if (data.instance !== activeInstance.value.id) return { error: 'assets.otherInstance' }
    return assetPullCommand({ id: data.id })
  } catch {
    return
  }
}
