// Assets as the browser shows them: the shared list, the actions on one, and their notices.
import { computed, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import type { AssetAssociation, AssetView } from '../../../../shared/assets'
import { assetTitle } from '../../../../shared/assets'
import { api, apiContext, segment } from '../../api/api'
import { t } from '../../plugins/i18n'
import { useWorkspaceStore } from '../../stores/workspace'
import { useViewStore } from '../../stores/view'
import { downloadMedia } from '../files/media'
import { notify, toastAction } from '../notify'

export type AssetOrder = 'created' | 'updated'

/** How this browser orders Asset timelines; the page and every terminal list follow it. */
export function useAssetOrder() {
  return useLocalStorage<AssetOrder>('canvas:assets:order', 'created', {
    listenToStorageChanges: true,
    writeDefaults: false,
  })
}

const time = (asset: AssetView, order: AssetOrder) =>
  order === 'updated' ? asset.updatedAt : asset.createdAt

/** Newest first, by creation or by last change. */
export const orderAssets = (assets: readonly AssetView[], order: AssetOrder) =>
  [...assets].sort((a, b) => time(b, order) - time(a, order))

/**
 * Where an Asset belongs, as the four ways a timeline shows it: nowhere (said as an upload when it
 * was one), a removed connection, a connection, or a terminal.
 */
export type AssetPlace =
  | { kind: 'none'; upload: boolean }
  | { kind: 'removed'; sourceId: string }
  | { kind: 'connection'; sourceId: string; name: string }
  | { kind: 'terminal'; sourceId: string; windowId: string; name: string; window: string }

export function useAssets() {
  const workspace = useWorkspaceStore()
  const view = useViewStore()
  const order = useAssetOrder()
  const all = computed(() => workspace.state?.assets ?? [])
  const enabled = computed(() => view.features.includes('assets'))

  /** Each Asset's place: a terminal that is open now, its connection, or neither. */
  function place(asset: AssetView): AssetPlace {
    if (!asset.sourceId) return { kind: 'none', upload: asset.origin === 'upload' }
    const source = workspace.state?.sources.find((item) => item.id === asset.sourceId)
    if (!source) return { kind: 'removed', sourceId: asset.sourceId }
    const window =
      asset.windowId &&
      workspace.resources
        .find((item) => item.id === asset.sourceId)
        ?.spaces.flatMap((space) => space.windows)
        .find((item) => item.id === asset.windowId)
    return window
      ? {
          kind: 'terminal',
          sourceId: source.id,
          windowId: window.id,
          name: source.name,
          window: window.name,
        }
      : { kind: 'connection', sourceId: source.id, name: source.name }
  }

  const ordered = computed(() => orderAssets(all.value, order.value))
  /** One terminal's Assets, newest first. */
  const ofWindow = (sourceId: string, windowId: string) =>
    ordered.value.filter((asset) => asset.sourceId === sourceId && asset.windowId === windowId)
  /** Whether a terminal received or changed an Asset since its list was last opened. */
  function unseen(sourceId: string, windowId: string) {
    const seen = workspace.state?.assetSeen[`${sourceId}/${windowId}`] ?? 0
    return ofWindow(sourceId, windowId).some((asset) => asset.updatedAt > seen)
  }
  function markSeen(sourceId: string, windowId: string) {
    if (!unseen(sourceId, windowId)) return
    void api('/api/asset-seen', {
      method: 'POST',
      body: JSON.stringify({ sourceId, windowId }),
    }).catch(() => {})
  }
  return { all, ordered, order, enabled, place, ofWindow, unseen, markSeen }
}

/** Deletes an Asset and its cards; the notice can undo it while the server keeps it. */
export async function deleteAsset(asset: AssetView) {
  const context = apiContext()
  const result = await api<{ undo?: { token: string; remainingMs: number } }>(
    `/api/assets/${segment(asset.id)}/remove`,
    { method: 'POST', body: '{}' },
    context,
  )
  if (!result.undo) return
  const { token, remainingMs } = result.undo
  notify.info(t('assets.deleted', { name: assetTitle(asset) }), {
    id: `asset-deleted:${asset.id}`,
    duration: remainingMs,
    actions: [
      {
        ...toastAction,
        label: t('app.undoRemoval'),
        onClick: () =>
          void api(
            `/api/asset-undo/${segment(token)}`,
            { method: 'POST', body: '{}' },
            context,
          ).catch(notify.error),
      },
    ],
  })
}

export const removeAssetFiles = (asset: AssetView, paths: string[]) =>
  api(`/api/assets/${segment(asset.id)}/remove`, {
    method: 'POST',
    body: JSON.stringify({ paths }),
  })

export const updateAsset = (
  asset: AssetView,
  patch: { description?: string; association?: AssetAssociation | null },
) =>
  api<AssetView>(`/api/assets/${segment(asset.id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })

export const restoreAssetVersion = (asset: AssetView, path: string, version: number) =>
  api<AssetView>(`/api/assets/${segment(asset.id)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ path, version }),
  })

export const addAssetCard = (canvasId: string, asset: AssetView, at: { x: number; y: number }) =>
  api(`/api/canvases/${segment(canvasId)}/assets`, {
    method: 'POST',
    body: JSON.stringify({ assetId: asset.id, ...at }),
  })

export function downloadAsset(asset: AssetView) {
  return downloadMedia(
    `/api/assets/${segment(asset.id)}/archive`,
    `${assetTitle(asset).replace(/\/$/u, '') || 'asset'}.zip`,
  )
}

/**
 * A notice each time a terminal sends files into an Asset while this browser watches; edits made
 * in a browser are not announced. One terminal's notices share one toast, which counts what
 * arrived; nothing shows while Assets are switched off.
 */
export function useAssetNotices(open: (asset: AssetView) => void) {
  const workspace = useWorkspaceStore()
  const assets = useAssets()
  // The last push of each Asset this browser has seen, kept for Assets that go and come back.
  let known: Map<string, number> | undefined
  let instance: string | undefined
  // The Assets each terminal's toast counts, while it shows.
  const counted = new Map<string, Set<string>>()
  watch(
    () => workspace.state?.assets,
    (list) => {
      if (!list) return
      // Another instance's Assets are all new to this browser, not newly sent.
      if (workspace.state?.instanceId !== instance) {
        instance = workspace.state?.instanceId
        known = undefined
      }
      const previous = known
      known = new Map(previous)
      for (const asset of list) if (asset.pushedAt) known.set(asset.id, asset.pushedAt)
      if (!previous || !assets.enabled.value) return
      for (const asset of list) {
        if (!asset.pushedAt || (previous.get(asset.id) ?? 0) >= asset.pushedAt) continue
        const key = `asset:${asset.sourceId ?? ''}/${asset.windowId ?? ''}`
        const ids = counted.get(key) ?? new Set<string>()
        counted.set(key, ids.add(asset.id))
        const count = ids.size
        const place = assets.place(asset)
        notify.info(count > 1 ? t('assets.arrivedMany', { count }) : t('assets.arrived'), {
          id: key,
          description: `${assetTitle(asset)}${place.kind === 'terminal' ? ` · ${place.window}` : ''}`,
          duration: 6000,
          actions: [
            {
              ...toastAction,
              label: t('common.open'),
              onClick: () => open(asset),
            },
          ],
          'onUpdate:open': (value: boolean) => {
            if (!value) counted.delete(key)
          },
        })
      }
    },
  )
}
