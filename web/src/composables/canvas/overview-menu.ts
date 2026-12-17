import { computed, h } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { ProgramStatus } from '../../../../shared/status'
import StatusDot from '../../components/StatusDot.vue'
import { statusLabel } from '../../utils/status'
import { useViewStore } from '../../stores/view'
import {
  overviewFocusStatuses,
  overviewPerRowChoices,
  overviewStatuses,
} from '../../utils/canvas/overview'

/** The same filter and arrangement choices live in the top bar and the fullscreen menu. */
export function useOverviewMenu() {
  const { t } = useI18n()
  const view = useViewStore()
  /** A choice that stays in the menu when picked, so several can be changed in one visit. */
  const choice = (label: string, checked: boolean, choose: (checked: boolean) => void) => ({
    type: 'checkbox' as const,
    label,
    checked,
    onSelect: (event: Event) => event.preventDefault(),
    onUpdateChecked: choose,
  })
  const toggleStatus = (status: ProgramStatus, checked: boolean) => {
    view.statuses = checked
      ? [...view.statuses, status]
      : view.statuses.filter((value) => value !== status)
  }
  return computed<DropdownMenuItem[][]>(() => [
    [
      { type: 'label', label: t('app.status') },
      choice(t('app.allStatuses'), !view.statusFiltered, (checked) => {
        view.statuses = checked ? [...overviewStatuses] : []
      }),
      choice(t('app.focus'), view.focusPreset, (checked) => {
        view.statuses = checked ? [...overviewFocusStatuses] : []
      }),
      ...overviewStatuses.map((status) => ({
        ...choice(
          status === 'unknown' ? t('app.other') : statusLabel(status),
          view.statuses.includes(status),
          (checked) => toggleStatus(status, checked),
        ),
        icon: () =>
          h('span', { class: 'flex w-3 shrink-0 items-center justify-center self-center' }, [
            h(StatusDot, { status, decorative: true }),
          ]),
      })),
    ],
    [
      choice(t('app.unplacedOnly'), view.scope === 'unplaced', (checked) => {
        view.scope = checked ? 'unplaced' : 'all'
      }),
    ],
    [
      { type: 'label', label: t('app.sort') },
      ...(['native', 'status'] as const).map((order) =>
        choice(
          t(order === 'native' ? 'app.nativeOrder' : 'app.statusOrder'),
          view.order === order,
          () => {
            view.order = order
          },
        ),
      ),
    ],
    [
      {
        label: t('app.windowsPerRow'),
        children: [
          overviewPerRowChoices.map((count) =>
            choice(count ? String(count) : t('app.noWrapping'), view.perRow === count, () => {
              view.perRow = count
            }),
          ),
        ],
      },
    ],
    [
      {
        label: t('app.reset'),
        disabled: !view.filtered && !view.arranged,
        onSelect: view.reset,
      },
    ],
  ])
}
