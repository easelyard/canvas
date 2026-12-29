import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { apiRevision, segment, write } from '../../api/api.ts'
import { useAutomationEdit } from '../automation/automation.ts'
import { copyIdItem } from '../copy-id.ts'
import { confirmAction } from '../dialogs.ts'
import { notify } from '../notify.ts'
import { retryTerminal } from '../terminal/terminals.ts'
import { editBackground, editCanvasName } from '../workspace/dialogs.ts'
import { useDoNotDisturb } from '../workspace/do-not-disturb.ts'
import { useOverviewMenu } from './overview-menu.ts'
import type { CanvasScene } from './scene/scene.ts'

type MenuT = ReturnType<typeof useI18n>['t']

function connectionsItem(t: MenuT, shell: CanvasScene['shell']) {
  return {
    label: t('app.connections'),
    icon: 'i-lucide-server',
    onSelect: () => {
      shell.connectionsOpen = true
    },
  }
}

function refreshItem(t: MenuT, workspace: CanvasScene['workspace'], refresh: () => Promise<void>) {
  return {
    label: t('app.refresh'),
    icon: 'i-lucide-refresh-cw',
    disabled: workspace.refreshing,
    onSelect: () => void refresh(),
  }
}

interface HeaderMenu {
  scene: CanvasScene
  shell: CanvasScene['shell']
  t: MenuT
  arranging: boolean
  overviewItems: { readonly value: DropdownMenuItem[][] }
  createItems: { readonly value: DropdownMenuItem[] }
  onCanvas: (action: () => unknown) => () => void
  workspace: CanvasScene['workspace']
  refresh: () => Promise<void>
}

/** In fullscreen this menu stands in for the whole header, and on touch for most of it. */
function headerItems({
  scene,
  shell,
  t,
  arranging,
  overviewItems,
  createItems,
  onCanvas,
  workspace,
  refresh,
}: HeaderMenu): DropdownMenuItem[] {
  const items: DropdownMenuItem[] = []
  if (shell.fullscreen) {
    items.push({ type: 'label', label: scene.name.value, ui: { itemLabel: 'max-w-48 truncate' } })
    if (scene.kind.value === 'overview')
      items.push({
        label: t('app.filterSort'),
        icon: 'i-lucide-list-filter',
        children: overviewItems.value,
      })
  } else {
    items.push(refreshItem(t, workspace, refresh))
    if (shell.mobile) items.push(connectionsItem(t, shell))
  }
  if (scene.custom.value) {
    if (shell.fullscreen || shell.mobile)
      items.push({
        label: t('app.addWindows'),
        icon: 'i-lucide-layers',
        onSelect: onCanvas(scene.windows.choose),
      })
    if (shell.fullscreen) items.push(...createItems.value)
    if (shell.mobile && !scene.layout.editing.value)
      items.push({
        label: t('app.layoutEdit'),
        disabled: arranging,
        icon: 'i-lucide-move',
        onSelect: onCanvas(scene.layout.start),
      })
  }
  const devices = scene.peers.list.value
  if (shell.fullscreen && devices.length)
    items.push({
      label: t('settings.devices'),
      icon: 'i-lucide-monitor-smartphone',
      children: devices,
    })
  return items
}

/** What can be done with the canvas shown, or with the Feature page that covers it. */
export function useCanvasMenu(scene: CanvasScene) {
  const { workspace, edits, shell, view, route } = scene
  const { t } = useI18n()
  const doNotDisturb = useDoNotDisturb()
  const arranging = useAutomationEdit('canvas', () => route.canvasId.value)
  const overviewItems = useOverviewMenu()

  /** An action whose focus belongs on the canvas leaves the drawer first. */
  const onCanvas = (action: () => unknown) => () => {
    shell.sidebarOpen = false
    void action()
  }
  /** A switch that stays in the menu when toggled. */
  const toggle = (
    label: string,
    icon: string,
    checked: boolean,
    change: (checked: boolean) => void,
  ) => ({
    type: 'checkbox' as const,
    label,
    icon,
    checked,
    onSelect: (event: Event) => event.preventDefault(),
    onUpdateChecked: change,
  })

  async function refresh() {
    const canvas = route.canvasId.value,
      revision = apiRevision.value
    await workspace.refresh()
    if (canvas !== route.canvasId.value || revision !== apiRevision.value) return
    for (const node of scene.nodes.all.value)
      if (node.type === 'terminal' && node.data.available) retryTerminal(node.data)
  }
  async function remove() {
    const canvas = scene.canvas.value
    if (!canvas || !(await scene.layout.leave())) return
    await confirmAction({
      title: t('app.deleteNamed', { name: canvas.name }),
      description: t('app.deleteCanvasDescription'),
      danger: true,
      button: t('app.deleteCanvas'),
      submit: async () => {
        if (!(await edits.flushNotes(canvas.id))) throw new Error(t('app.notesUnsaved'))
        await write(`/api/canvases/${segment(canvas.id)}`, 'DELETE')
        edits.discard(canvas.id)
        await workspace.sync().catch(notify.error)
      },
    })
  }

  const createItems = computed<DropdownMenuItem[]>(() => [
    {
      label: t('app.addNote'),
      icon: 'i-lucide-sticky-note',
      onSelect: onCanvas(scene.windows.addNote),
    },
    ...(view.features.includes('assets')
      ? [
          {
            label: t('app.uploadFile'),
            icon: 'i-lucide-upload',
            disabled: !!scene.fileDrop.progress.value,
            onSelect: onCanvas(scene.fileDrop.chooseFiles),
          },
        ]
      : []),
  ])
  type Item = DropdownMenuItem | (typeof scene.peers.list.value)[number]
  const items = computed<Item[][]>(() => {
    if (shell.featurePage)
      return [
        ...(scene.featureHeader.current.value?.more ?? []),
        ...(shell.mobile ? [[connectionsItem(t, shell)]] : []),
      ]
    const id = route.canvasId.value
    return [
      ...(shell.fullscreen
        ? [[connectionsItem(t, shell), refreshItem(t, workspace, refresh)]]
        : []),
      [
        ...headerItems({
          scene,
          shell,
          t,
          arranging: !!arranging.value?.active,
          overviewItems,
          createItems,
          onCanvas,
          workspace,
          refresh,
        }),
        {
          label: t('app.background'),
          icon: 'i-lucide-image',
          onSelect: () => void editBackground(id),
        },
      ],
      [
        // Each canvas keeps its own quiet, system canvases included.
        toggle(
          t('app.doNotDisturb'),
          'i-lucide-bell-off',
          doNotDisturb.canvasMuted(id),
          (checked) => doNotDisturb.setCanvas(id, checked),
        ),
        toggle(t('app.minimap'), 'i-lucide-map', view.minimap, (checked) => {
          view.minimap = checked
        }),
        toggle(t('app.navigation'), 'i-lucide-panel-bottom', view.navigation, (checked) => {
          view.navigation = checked
        }),
      ],
      ...(scene.custom.value
        ? [
            [
              {
                label: t('app.renameCanvas'),
                icon: 'i-lucide-pencil',
                onSelect: () => void editCanvasName(scene.canvas.value),
              },
              copyIdItem(id),
              {
                label: t('app.deleteCanvas'),
                icon: 'i-lucide-trash',
                color: 'error' as const,
                onSelect: () => void remove(),
              },
            ],
          ]
        : []),
    ]
  })

  return { items, createItems }
}
