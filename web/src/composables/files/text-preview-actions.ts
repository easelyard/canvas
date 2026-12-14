import { computed, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../../plugins/i18n.ts'
import { isMarkdownFile } from '../../utils/notes/markdown.ts'
import { textCapabilities } from '../../utils/files/code-preview-language.ts'

type View = Record<'rendered' | 'wrap' | 'formatted' | 'highlighted', Ref<boolean>>
/**
 * The toolbar and its menu use the same native action items and conditions. The tools that act on
 * the text as written (format, highlight, wrap) come and go with Source/Rendered, so they come
 * first, and the toggle stays last, where it does not move when they do. A page of a site this
 * browser previews (`site`) switches to the site in place, and while it shows, the text tools go;
 * a file read from a connection still previews from its original directory, in a new tab.
 */
export function useTextPreviewActions(
  filename: MaybeRefOrGetter<string>,
  view: View,
  options: {
    originPreview?: MaybeRefOrGetter<boolean | undefined>
    busy?: MaybeRefOrGetter<boolean>
    hideSite?: MaybeRefOrGetter<boolean>
    preview(): void
    /** Whether the site this file is a page of shows; absent when it is no such page. */
    site?: MaybeRefOrGetter<boolean | undefined>
    toggleSite?(): void
  },
) {
  return computed<DropdownMenuItem[]>(() => {
    const name = toValue(filename),
      capabilities = textCapabilities(name),
      markup = isMarkdownFile(name) || capabilities.html,
      site = toValue(options.originPreview) ? undefined : toValue(options.site)
    return [
      ...(site ? [] : textTools(markup, capabilities, view)),
      ...(site !== undefined
        ? [
            {
              slot: 'site',
              label: t('panels.site.preview'),
              icon: 'i-lucide-globe',
              type: 'checkbox' as const,
              checked: site,
              onUpdateChecked: () => options.toggleSite?.(),
            },
          ]
        : !toValue(options.hideSite) && markup
          ? [
              {
                slot: 'site',
                label: t('panels.preview.site'),
                icon: 'i-lucide-square-arrow-out-up-right',
                title: t(
                  toValue(options.originPreview)
                    ? 'panels.preview.site'
                    : 'panels.preview.noSource',
                ),
                disabled: !toValue(options.originPreview) || toValue(options.busy),
                loading: !!toValue(options.busy),
                onSelect: options.preview,
              },
            ]
          : []),
    ]
  })
}

function textTools(
  markup: boolean,
  capabilities: ReturnType<typeof textCapabilities>,
  view: View,
): DropdownMenuItem[] {
  const toggle = (slot: string, icon: string, model: Ref<boolean>): DropdownMenuItem => ({
    slot,
    label: t(`panels.preview.${slot}`),
    icon,
    type: 'checkbox',
    checked: model.value,
    onUpdateChecked: (value) => {
      model.value = value
    },
  })
  return [
    ...(!markup || !view.rendered.value
      ? [
          ...(capabilities.format ? [toggle('format', 'i-lucide-list-tree', view.formatted)] : []),
          ...(capabilities.highlight
            ? [toggle('highlight', 'i-lucide-palette', view.highlighted)]
            : []),
          toggle('wrap', 'i-lucide-wrap-text', view.wrap),
        ]
      : []),
    ...(markup
      ? [
          {
            slot: 'source',
            label: t('panels.preview.source'),
            title: t(view.rendered.value ? 'panels.preview.source' : 'panels.preview.rendered'),
            icon: 'i-lucide-code',
            type: 'checkbox' as const,
            checked: !view.rendered.value,
            onUpdateChecked: (value: boolean) => {
              view.rendered.value = !value
            },
          },
        ]
      : []),
  ]
}
