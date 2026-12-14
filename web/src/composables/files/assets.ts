// Assets as the browser shows them: timeline pages, the actions on one, and their notices.
import { computed, type Ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import {
  assetSize,
  type AssetAssociation,
  type AssetOrder,
  type AssetView,
} from '../../../../shared/assets.ts'
import { api, apiContext, segment } from '../../api/api.ts'
import { i18n, t } from '../../plugins/i18n.ts'
import { formatBytes } from '../../utils/files/bytes.ts'
import { assetPageParams, type AssetPageQuery } from '../../utils/files/asset-page.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { useViewStore } from '../../stores/view.ts'
import { useWindowPlace, type WindowPlace } from '../workspace/window-place.ts'
import { usePageSize, usePagedList } from '../paged-list.ts'
import { downloadMedia } from '../files/media.ts'
import { notify, toastAction } from '../notify.ts'

/** How timelines show an Asset's files: as a tree, or as icons in folders. */
export type AssetDisplay = 'tree' | 'icons'
/** The menu item that switches a list of files between icons and the tree. */
export const displayItem = (display: Ref<AssetDisplay>): DropdownMenuItem =>
  display.value === 'icons'
    ? {
        label: t('assets.showTree'),
        icon: 'i-lucide-list-tree',
        onSelect: () => (display.value = 'tree'),
      }
    : {
        label: t('assets.showIcons'),
        icon: 'i-lucide-layout-grid',
        onSelect: () => (display.value = 'icons'),
      }

/** An Asset's name, as this browser says it wherever the Asset is named. */
export const assetLabel = (asset: { name: string }) => asset.name
/** What an Asset holds, said after its name: its size, and its files' count when there are more. */
export function assetHolding(asset: Pick<AssetView, 'files'>) {
  const size = formatBytes(assetSize(asset), i18n.global.n)
  return asset.files.length > 1 ? `${t('assets.files', asset.files.length)} · ${size}` : size
}

// How this browser shows timelines: the page and every terminal list follow the same choices.
const shared = { listenToStorageChanges: true, writeDefaults: false }
export const useAssetOrder = () =>
  useLocalStorage<AssetOrder>('canvas:assets:order', 'created', shared)
export const useAssetDisplay = () =>
  useLocalStorage<AssetDisplay>('canvas:assets:display', 'tree', shared)
export const useAssetPageSize = () => usePageSize('canvas:assets:page-size')

/**
 * Where an Asset belongs: a terminal, a connection, or a connection since removed. An Asset that
 * never had one (a browser upload) has no place, and shows only how it came in, its provenance.
 */
export type AssetPlace = WindowPlace

export function useAssets() {
  const workspace = useWorkspaceStore()
  const view = useViewStore()
  const enabled = computed(() => view.features.includes('assets'))
  const windowPlace = useWindowPlace()

  /** Each Asset's place: a terminal that is open now, its connection, or none. */
  function place(asset: Pick<AssetView, 'runtimeId' | 'windowId'>): AssetPlace | undefined {
    const runtime = workspace.runtimes.find((item) => item.id === asset.runtimeId)
    return runtime ? windowPlace({ runtimeId: runtime.id, windowId: asset.windowId }) : undefined
  }

  /** Whether one of a terminal's Assets came or changed since a person last opened it. */
  const unseen = (runtimeId: string, windowId: string) =>
    !!workspace.state?.assets.unseen.includes(`${runtimeId}/${windowId}`)
  /** Assets that came or changed since a person last opened them. */
  const unread = computed(() => workspace.state?.assets.unread ?? 0)
  /** Moves on with every change to an Asset. */
  const revision = computed(() => workspace.state?.assets.revision ?? 0)
  return { enabled, place, unseen, unread, revision }
}

/**
 * A person opened the Asset — a click or keyboard activation on its row, card or tree, or a file
 * it holds. An unread Asset is read on the server, which tells every list; no browser keeps a
 * read mark of its own, and what is on screen reads nothing by itself.
 */
export function readAsset(asset: { id: string; unread: boolean }) {
  if (!asset.unread) return
  // A failed mark leaves it unread: the next action says it again, and every list still shows it.
  void api(`/api/assets/${segment(asset.id)}/read`, { method: 'POST' }).catch(() => {})
}

/**
 * The one way a surface reads the Asset a person acts on: bind it to a captured click, or call it
 * from the keyboard path that opens a fold. A surface never decides read state from what it shows.
 */
export function useAssetRead() {
  return (asset: { id: string; unread: boolean } | undefined) => {
    if (asset) readAsset(asset)
  }
}

/**
 * One timeline page from the server, fetched again when the query changes or any Asset does; no
 * query, no page. The answer names its page, which differs from the one asked for when a focus
 * picked it or the timeline got shorter; asking next for that page, without the focus, is the
 * question already answered.
 */
export function useAssetPage(query: () => AssetPageQuery | undefined) {
  const workspace = useWorkspaceStore()
  return usePagedList<AssetView>(
    '/api/assets',
    () => {
      const asked = query()
      return asked && assetPageParams(asked)
    },
    () => workspace.state?.assets.revision,
  )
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
  notify.info(t('assets.deleted', { name: assetLabel(asset) }), {
    id: `asset-deleted:${asset.id}`,
    // The server keeps it `remainingMs`; the notice must end before that, or it offers an
    // Undo that already expired.
    duration: Math.max(1500, remainingMs - 2000),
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
  patch: { name?: string; description?: string; association?: AssetAssociation | null },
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

export const addAssetCard = (canvasId: string, asset: AssetView, at: { x: number; y: number }) => {
  readAsset(asset)
  return api(`/api/canvases/${segment(canvasId)}/assets`, {
    method: 'POST',
    body: JSON.stringify({ assetId: asset.id, ...at }),
  })
}

export function downloadAsset(asset: AssetView) {
  readAsset(asset)
  return downloadMedia(`/api/assets/${segment(asset.id)}/archive`, `${assetLabel(asset)}.zip`)
}
