import type { Ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { FileMode } from '../../composables/files/file-view.ts'
import { t } from '../../plugins/i18n.ts'
import { textCapabilities } from './code-preview-language.ts'
import { isMarkup } from './markup.ts'

/**
 * How a text file is read, as items for a toolbar and its menu alike. The tools that act on the
 * text as written come and go with the source, so they come first, and the toggle between source
 * and rendered stays last, where it does not move when they do.
 */
export function textTools(filename: string, view: Ref<FileMode>): DropdownMenuItem[] {
  const { mode, wrap, formatted, highlighted } = view.value
  const { format, highlight } = textCapabilities(filename)
  const toggle = (
    slot: string,
    icon: string,
    checked: boolean,
    change: (checked: boolean) => Partial<FileMode>,
  ): DropdownMenuItem => ({
    slot,
    label: t(`panels.preview.${slot}`),
    icon,
    type: 'checkbox',
    checked,
    onUpdateChecked: (value) => {
      view.value = { ...view.value, ...change(value) }
    },
  })
  const tools = [
    ...(format
      ? [toggle('format', 'i-lucide-list-tree', formatted, (on) => ({ formatted: on }))]
      : []),
    ...(highlight
      ? [toggle('highlight', 'i-lucide-palette', highlighted, (on) => ({ highlighted: on }))]
      : []),
    toggle('wrap', 'i-lucide-wrap-text', wrap, (on) => ({ wrap: on })),
  ]
  if (!isMarkup(filename)) return tools
  const source = toggle('source', 'i-lucide-code', mode === 'source', (on) => ({
    mode: on ? 'source' : 'rendered',
  }))
  source.title = t(mode === 'source' ? 'panels.preview.rendered' : 'panels.preview.source')
  return mode === 'source' ? [...tools, source] : [source]
}

/** Opens a page read from a connection where it came from, in a new tab, while that is known. */
export const originPreviewItem = (origin: {
  available: boolean
  busy?: boolean
  open(): void
}): DropdownMenuItem => ({
  slot: 'site',
  label: t('panels.preview.site'),
  icon: 'i-lucide-square-arrow-out-up-right',
  title: t(origin.available ? 'panels.preview.site' : 'panels.preview.noSource'),
  disabled: !origin.available || origin.busy,
  loading: origin.busy,
  onSelect: origin.open,
})
