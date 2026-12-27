import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../plugins/i18n.ts'
import { copyText } from './clipboard.ts'

/**
 * A menu's offer of the ID by which the CLI and agents name what the menu belongs to. A card gives
 * the document it is shown in, as one in picture-in-picture copies from its own window.
 */
export const copyIdItem = (id: string, document?: Document) =>
  ({
    label: t('common.copyId'),
    icon: 'i-lucide-hash',
    onSelect: () => void copyText(id, {}, { document }),
  }) satisfies DropdownMenuItem
