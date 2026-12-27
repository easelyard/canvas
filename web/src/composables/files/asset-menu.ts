import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { AssetView } from '../../../../shared/assets.ts'
import { t } from '../../plugins/i18n.ts'
import { copyIdItem } from '../copy-id.ts'
import { notify } from '../notify.ts'
import { copyAssetPull } from './asset-transfer.ts'
import { deleteAsset, downloadAsset, readAsset } from './assets.ts'
import { editAssetDetails, editAssetOwner } from './dialogs.ts'
import { presentSite } from './downloads.ts'

/** What an Asset's menus offer about the whole Asset; each menu picks from these in its order.
 * `page` is where the site opens, if not at its start; `document` is the one the menu is in. */
export const assetMenuItems = (
  asset: AssetView,
  { page, document }: { page?: string; document?: Document } = {},
) =>
  ({
    site: {
      label: t('assets.previewSite'),
      icon: 'i-lucide-globe',
      onSelect: () => presentSite(asset, page),
    },
    download: {
      label: t('assets.downloadAll'),
      icon: 'i-lucide-folder-down',
      onSelect: () => void downloadAsset(asset).catch(notify.error),
    },
    copyPull: {
      label: t('assets.copyPull'),
      icon: 'i-lucide-terminal',
      onSelect: () => {
        readAsset(asset)
        copyAssetPull(asset, document)
      },
    },
    details: {
      label: t('assets.editDetails'),
      icon: 'i-lucide-pencil',
      onSelect: () => void editAssetDetails(asset),
    },
    owner: {
      label: t('assets.changeOwner'),
      icon: 'i-lucide-square-terminal',
      onSelect: () => void editAssetOwner(asset),
    },
    copyId: copyIdItem(asset.id, document),
    delete: {
      label: t('assets.delete'),
      icon: 'i-lucide-trash',
      color: 'error',
      onSelect: () => void deleteAsset(asset).catch(notify.error),
    },
  }) satisfies Record<string, DropdownMenuItem>
