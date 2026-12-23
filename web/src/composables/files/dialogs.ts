import AssetDetailsDialog from '../../components/files/AssetDetailsDialog.vue'
import AssetOwnerDialog from '../../components/files/AssetOwnerDialog.vue'
import type { AssetView } from '../../../../shared/assets.ts'
import { t } from '../../plugins/i18n.ts'
import { ask, confirmAction } from '../dialogs.ts'

/** Asks before files take paths an Asset already has; resolves whether to keep them as new versions. */
export const confirmAssetReplace = async (paths: readonly string[]) =>
  !!(await confirmAction({
    title: t('assets.replaceTitle'),
    description: t('assets.replaceDescription', { paths: paths.join(', ') }),
    button: t('assets.replace'),
    submit: async () => {},
  }))
/** Choose the terminal an Asset belongs to. Resolves true once it changed. */
export const editAssetOwner = (asset: AssetView) => ask<boolean>(AssetOwnerDialog, { asset })
/** Name an Asset and say what it is. Resolves true once it changed. */
export const editAssetDetails = (asset: AssetView) => ask<boolean>(AssetDetailsDialog, { asset })
