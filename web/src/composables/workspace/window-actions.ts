// A window's own actions, wherever the window is offered: its card's … menu and its row in the
// connections panel. Both read this one list, so an action added to a window appears in both, with
// the same label, icon, state and effect. The card adds only what belongs to its view (keyboard,
// zoom, composer, Assets, recording, a new tab beside it) around these.
import type { TerminalRef } from '../../../../shared/ids.ts'
import { computed, type ComputedRef } from 'vue'
import { t } from '../../plugins/i18n.ts'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { keepWindow } from '../automation/actions.ts'
import { useAutomation } from '../automation/automation.ts'
import { chooseCanvases } from './dialogs.ts'
import { useDoNotDisturb } from './do-not-disturb.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'
import type { PaneRef } from '../../../../shared/pane-context.ts'
import { api, apiContext, isCurrentApi, uuid } from '../../api/api.ts'
import { copyIdItem } from '../copy-id.ts'
import { useCardWindow } from '../document-focus.ts'
import { notify } from '../notify.ts'
import { presentDirectory } from '../terminal/directories.ts'
import { windowPath } from '../terminal/terminal-files.ts'

export function workingDirectoryAction(terminalId: string, target?: PaneRef) {
  return {
    label: t('panels.directory.openWorking'),
    icon: 'i-lucide-folder-open',
    async onSelect() {
      const context = apiContext()
      const pane = target && { bootId: target.bootId, paneId: target.paneId }
      try {
        const { path, authority } = await api<{ path: string; authority?: unknown }>(
          `${windowPath({ terminalId })}/working-directory`,
          { method: 'POST', body: JSON.stringify({ pane }) },
          context,
        )
        if (isCurrentApi(context)) presentDirectory(uuid(), path, authority)
      } catch {
        if (isCurrentApi(context)) notify.error(t('panels.scan.unresolved'))
      }
    },
  }
}

export interface WindowActionState {
  /** The window is on a connection that answers, so it can be renamed or closed. */
  available: boolean
  /** The window has closed; only what still makes sense of a closed window is offered. */
  closed: boolean
  /** Scan and working directory both need a live terminal. */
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
  window: () => TerminalRef,
  state: () => WindowActionState,
  openSettings: () => void,
): WindowActions {
  const { document } = useCardWindow()
  const automation = useAutomation()
  const doNotDisturb = useDoNotDisturb()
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
      { ...workingDirectoryAction(ref.terminalId), disabled: !scannable || closed },
      {
        label: t('app.canvases'),
        icon: 'i-lucide-layout-grid',
        onSelect: () => void chooseCanvases({ kind: 'terminal', ...ref }),
      },
      ...(automation.enabled.value
        ? [
            {
              type: 'checkbox' as const,
              label: t('automation.exclusive'),
              icon: 'i-lucide-lock',
              checked: automation.exclusive(ref.terminalId),
              disabled: closed,
              onUpdateChecked: (checked: boolean) =>
                void keepWindow({ terminalId: ref.terminalId }, checked),
            },
          ]
        : []),
      {
        type: 'checkbox' as const,
        label: t('app.doNotDisturb'),
        icon: 'i-lucide-bell-off',
        checked: doNotDisturb.windowMuted(ref.terminalId),
        disabled: closed,
        onSelect: (event: Event) => event.preventDefault(),
        onUpdateChecked: (checked: boolean) => doNotDisturb.setWindow(ref.terminalId, checked),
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
      copyIdItem(ref.terminalId, document),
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
