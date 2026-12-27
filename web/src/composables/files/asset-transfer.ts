import type { AssetView } from '../../../../shared/assets.ts'
import { isId } from '../../../../shared/ids.ts'
import { copyText } from '../clipboard.ts'
import { activeInstance } from '../instances/instances.ts'

/** Carries a whole Asset to a terminal, which pastes the command that pulls it. */
export const CANVAS_ASSET_TYPE = 'application/x-canvas-asset'

/** The command a terminal runs to take this Asset. */
const assetPullCommand = (asset: Pick<AssetView, 'id'>) => `canvas assets pull ${asset.id}`

export function copyAssetPull(asset: Pick<AssetView, 'id'>, document?: Document) {
  const reference = JSON.stringify({ instance: activeInstance.value.id, id: asset.id })
  void copyText(assetPullCommand(asset), { [CANVAS_ASSET_TYPE]: reference }, { document })
}

/** Only the source instance's CLI can pull the pasted Asset. */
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
