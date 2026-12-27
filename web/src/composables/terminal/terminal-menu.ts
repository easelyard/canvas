import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, type Ref } from 'vue'
import type { TerminalData } from '../../api/types.ts'
import { t } from '../../plugins/i18n.ts'
import type { useCanvasJumps } from '../canvas/canvas-jumps.ts'
import { contentZoomMenu } from '../canvas/content-zoom-menu.ts'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import { useWindowActions } from '../workspace/window-actions.ts'
import type { MountedTerminal } from './mounted-terminal.ts'
import type { useRecordingControl } from './recording-control.ts'
import type { useTerminalPanels } from './terminal-panels.ts'

interface TerminalMenuParts {
  mounted: MountedTerminal
  panels: ReturnType<typeof useTerminalPanels>
  recording: ReturnType<typeof useRecordingControl>
  jumps: ReturnType<typeof useCanvasJumps>['jumps']
  zoom: Ref<number>
  resetZoom: () => void
  /** Automation drives the window, so its keyboard is not offered. */
  takenOver: Readonly<Ref<boolean>>
  canRecord: Readonly<Ref<boolean>>
  composer: Readonly<
    Ref<{ menu: readonly DropdownMenuItem[]; claimKeyboard: () => void } | undefined>
  >
  openSettings: () => void
}

/**
 * What a terminal card's header offers: its shortcuts, and the menu that has them and the rest.
 * The window's own actions are the ones its row in Connections offers (useWindowActions); the card
 * adds what belongs to its view around them.
 */
export function useTerminalMenu(id: string, data: () => TerminalData, parts: TerminalMenuParts) {
  const { mounted, panels, recording, jumps, zoom, resetZoom, takenOver, canRecord, composer } =
    parts
  const { status, terminal, connected, closed, kept, touchKeyboard, appShowing } = mounted
  const { canCompose, canShowAssets, draft, unseen } = panels
  const scene = useCanvasScene()

  const hasKeyboard = computed(() => touchKeyboard.value && !appShowing.value)
  const hasZoom = computed(() => data().focus && !appShowing.value)
  const shortcuts = computed(() => [
    ...(jumps.value.some(({ possible }) => possible) ? ['previous', 'next'] : []),
    ...(hasKeyboard.value ? ['keyboard'] : []),
    ...(hasZoom.value ? ['zoom'] : []),
    ...(canCompose.value ? ['composer'] : []),
    ...(canShowAssets.value ? ['assets'] : []),
    ...(canRecord.value ? ['record'] : []),
  ])
  // A draft or unseen Assets mark their shortcuts, or the menu and its items when they are there;
  // each is read only while its shortcut is offered. A recording marks them as live, a dashcam as on.
  const attention = computed(() => ({
    ...(canCompose.value && draft.value ? { composer: 'unseen' as const } : {}),
    ...(canShowAssets.value && unseen.value ? { assets: 'unseen' as const } : {}),
    ...(canRecord.value && recording.kind.value !== 'idle'
      ? { record: recording.kind.value === 'dashcam' ? ('on' as const) : ('live' as const) }
      : {}),
  }))

  const keyboardLabel = computed(() =>
    t(
      status.value.keyboardRequested
        ? 'terminal.action.hideKeyboard'
        : 'terminal.action.showKeyboard',
    ),
  )
  function toggleKeyboard() {
    if (status.value.keyboardRequested) terminal.value?.blur()
    else if (panels.shown.value === 'composer') composer.value?.claimKeyboard()
    else terminal.value?.focus({ keyboard: true })
  }

  function newWindow() {
    const { runtimeId, nativeSpaceId, canvasId } = data()
    const anchor = scene.workspace.canvases
      .find((item) => item.id === canvasId)
      ?.nodes.find((node) => node.id === id)
    if (anchor?.type === 'terminal' && nativeSpaceId)
      scene.windows.createWindow(runtimeId, nativeSpaceId, {
        canvasId,
        anchor,
        focusedId: scene.focus.terminal.value?.id === id ? id : undefined,
      })
  }
  const newWindowItem = computed<DropdownMenuItem[]>(() => {
    const { overview, available, runtimeId, nativeSpaceId } = data()
    if (overview || !nativeSpaceId) return []
    const { creating, creationId } = scene.windows
    return [
      {
        label: t('app.newWindow'),
        icon: 'i-lucide-square-plus',
        disabled: !available || closed.value || creating.has(creationId(runtimeId, nativeSpaceId)),
        onSelect: newWindow,
      },
    ]
  })

  const windowActions = useWindowActions(
    scene,
    data,
    () => ({
      available: data().available,
      closed: closed.value,
      // Both reads use a live terminal, which a shown capture app covers.
      scannable: kept.value && connected.value && !appShowing.value,
    }),
    parts.openSettings,
  )
  const menu = computed<DropdownMenuItem[]>(() => [
    ...(hasKeyboard.value
      ? [
          {
            slot: 'keyboard',
            label: keyboardLabel.value,
            icon: 'i-lucide-keyboard',
            disabled: takenOver.value,
            onSelect: toggleKeyboard,
          },
        ]
      : []),
    ...(hasZoom.value
      ? contentZoomMenu(zoom, !data().available, {
          reset: resetZoom,
          resetLabel: t('terminal.settings.restoreDefault'),
        })
      : []),
    ...newWindowItem.value,
    ...(canCompose.value
      ? [
          {
            slot: 'composer',
            label: t('terminal.composer.title'),
            icon: 'i-lucide-square-pen',
            onSelect: () => panels.toggle('composer'),
          },
        ]
      : []),
    ...(composer.value?.menu ?? []),
    ...(canShowAssets.value
      ? [
          {
            slot: 'assets',
            label: t('assets.title'),
            icon: 'i-lucide-package',
            onSelect: () => panels.toggle('assets'),
          },
        ]
      : []),
    ...(canRecord.value
      ? [
          {
            slot: 'record',
            label: recording.label.value,
            icon: recording.icon.value,
            children: recording.items.value,
          },
        ]
      : []),
    ...windowActions.items.value,
    windowActions.close.value,
  ])
  return { shortcuts, attention, menu, keyboardLabel, toggleKeyboard }
}
