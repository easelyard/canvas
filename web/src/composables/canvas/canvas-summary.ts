import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CanvasScene } from './scene/scene.ts'

/** What the canvas holds, in the words shown beside its name. */
export function useCanvasSummary({ workspace, view, kind, canvas, graph, paging }: CanvasScene) {
  const { t } = useI18n()
  return computed(() => {
    if (workspace.pending || workspace.undiscoveredRuntimes.length) return ''
    if (kind.value === 'working-set') return t('app.windowCount', paging.pages.value.length)
    if (kind.value === 'overview') {
      const total = workspace.allWindows.length
      return view.filtered
        ? t('app.filteredWindows', { visible: graph.visibleOverviewCount.value, total })
        : t('app.overviewCount', {
            connections: t('app.connectionCount', workspace.connections.length),
            windows: t('app.windowCount', total),
          })
    }
    const count = (type: string) =>
      canvas.value?.nodes.filter((node) => node.type === type).length ?? 0
    const windows = count('terminal'),
      notes = count('note'),
      assets = view.features.includes('assets') ? count('asset') : 0
    return (
      [
        windows && t('app.windowCount', windows),
        notes && t('app.noteCount', notes),
        assets && t('app.assetCount', assets),
      ]
        .filter(Boolean)
        .join(' · ') || t('app.emptyCanvas')
    )
  })
}
