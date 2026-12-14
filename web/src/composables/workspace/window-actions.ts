// A window's own actions, wherever the window is offered: its card's … menu and its row in the
// connections panel. Both read this one list, so an action added to a window appears in both, with
// the same label, icon, state and effect. The card adds only what belongs to its view (keyboard,
// zoom, composer, Assets, recording, a new tab beside it) around these.
import { computed, type ComputedRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { keepWindow, useAutomation } from './automation.ts'
import { useDnd } from './dnd.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'
import type { WindowRef } from '../../utils/workspace/canvas-membership.ts'

export interface WindowActionState {
  /** The window is on a connection that answers, so it can be renamed or closed. */
  available: boolean
  /** The window has closed; only what still makes sense of a closed window is offered. */
  closed: boolean
  /** Scan reads the painted terminal; the card says when it has none to read. */
  scannable: boolean
}

export interface WindowActions {
  /** The window's own actions, before its destructive end. */
  items: ComputedRef<DropdownMenuItem[]>
  /** Closing the window: last, in a group of its own. */
  close: ComputedRef<DropdownMenuItem>
}

export function useWindowActions(
  scene: CanvasScene,
  window: () => WindowRef,
  state: () => WindowActionState,
  openSettings: () => void,
): WindowActions {
  const { t } = useI18n()
  const automation = useAutomation()
  const dnd = useDnd()
  const items = computed<DropdownMenuItem[]>(() => {
    const ref = window()
    const { available, closed, scannable } = state()
    return [
      {
        label: t('panels.scan.title'),
        icon: 'i-lucide-scan-text',
        disabled: !scannable || closed,
        onSelect: () => scene.cards.scan(ref),
      },
      {
        label: t('app.canvases'),
        icon: 'i-lucide-layout-grid',
        onSelect: () => scene.dialogs.canvasMembership({ target: { kind: 'terminal', ...ref } }),
      },
      ...(automation.enabled.value
        ? [
            {
              type: 'checkbox' as const,
              label: t('automation.keepExclusive'),
              icon: 'i-lucide-lock',
              checked: automation.exclusive(ref.runtimeId, ref.windowId),
              disabled: closed,
              onUpdateChecked: (checked: boolean) =>
                void keepWindow({ runtimeId: ref.runtimeId, windowId: ref.windowId }, checked),
            },
          ]
        : []),
      {
        type: 'checkbox' as const,
        label: t('terminal.action.doNotDisturb'),
        icon: 'i-lucide-bell-off',
        checked: dnd.windowMuted(ref.runtimeId, ref.windowId),
        disabled: closed,
        onSelect: (event: Event) => event.preventDefault(),
        onUpdateChecked: (checked: boolean) => dnd.setWindow(ref.runtimeId, ref.windowId, checked),
      },
      {
        label: t('app.renameWindow'),
        icon: 'i-lucide-pencil',
        disabled: !available || closed,
        onSelect: () => scene.windows.editWindow(ref, 'rename'),
      },
      {
        label: t('terminal.settings.title'),
        icon: 'i-lucide-settings',
        onSelect: openSettings,
      },
    ]
  })
  const close = computed<DropdownMenuItem>(() => {
    const { available, closed } = state()
    return {
      label: t('app.closeWindow'),
      icon: 'i-lucide-trash',
      color: 'error',
      disabled: !available || closed,
      onSelect: () => scene.windows.editWindow(window(), 'close'),
    }
  })
  return { items, close }
}
