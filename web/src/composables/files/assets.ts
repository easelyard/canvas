// Assets as the browser shows them: timeline pages, the actions on one, and their notices.
import { computed, ref, shallowRef, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import {
  assetPageSizes,
  assetTitle,
  defaultAssetPageSize,
  type AssetAssociation,
  type AssetOrder,
  type AssetPage,
  type AssetView,
} from '../../../../shared/assets'
import { api, apiContext, segment } from '../../api/api'
import { t } from '../../plugins/i18n'
import { useWorkspaceStore } from '../../stores/workspace'
import { useViewStore } from '../../stores/view'
import { downloadMedia } from '../files/media'
import { notify, toastAction } from '../notify'

/** How timelines show an Asset's files: as a tree, or as icons in folders. */
export type AssetDisplay = 'tree' | 'icons'

// How this browser shows timelines: the page and every terminal list follow the same choices.
const shared = { listenToStorageChanges: true, writeDefaults: false }
export const useAssetOrder = () =>
  useLocalStorage<AssetOrder>('canvas:assets:order', 'created', shared)
export const useAssetDisplay = () =>
  useLocalStorage<AssetDisplay>('canvas:assets:display', 'tree', shared)
export function useAssetPageSize() {
  const stored = useLocalStorage<number>('canvas:assets:page-size', defaultAssetPageSize, shared)
  return computed({
    get: () =>
      (assetPageSizes as readonly number[]).includes(stored.value)
        ? stored.value
        : defaultAssetPageSize,
    set: (value: number) => (stored.value = value),
  })
}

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
  const enabled = computed(() => view.features.includes('assets'))

  /** Each Asset's place: a terminal that is open now, its connection, or neither. */
  function place(asset: Pick<AssetView, 'sourceId' | 'windowId' | 'origin'>): AssetPlace {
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

  /** Whether a terminal received or changed an Asset since its list was last opened. */
  const unseen = (sourceId: string, windowId: string) =>
    !!workspace.state?.assets.unseen.includes(`${sourceId}/${windowId}`)
  function markSeen(sourceId: string, windowId: string) {
    if (!unseen(sourceId, windowId)) return
    void api('/api/asset-seen', {
      method: 'POST',
      body: JSON.stringify({ sourceId, windowId }),
    }).catch(() => {})
  }
  /** Assets changed since the Assets page or their terminal's list was last opened. */
  const unread = computed(() => workspace.state?.assets.unread ?? 0)
  /** The Assets page shows what is there now. */
  const markAllSeen = () =>
    void api('/api/asset-seen', { method: 'POST', body: '{}' }).catch(() => {})
  /** Moves on with every change to an Asset. */
  const revision = computed(() => workspace.state?.assets.revision ?? 0)
  return { enabled, place, unseen, markSeen, unread, markAllSeen, revision }
}

export interface AssetPageQuery {
  order: AssetOrder
  size: number
  page: number
  /** Ask for the page that holds this Asset. */
  focus?: string
  /** Only this terminal's Assets. */
  window?: { sourceId: string; windowId: string }
}

/**
 * One timeline page from the server, fetched again when the query changes, when any Asset
 * changes, or when the instance does; no query, no page. The answer names its page, which differs
 * from the one asked for when a focus picked it or the timeline got shorter.
 */
export function useAssetPage(query: () => AssetPageQuery | undefined) {
  const workspace = useWorkspaceStore()
  const result = shallowRef<AssetPage>()
  const failed = ref('')
  let latest = 0
  watch(
    () =>
      [
        JSON.stringify(query()),
        workspace.state?.instanceId,
        workspace.state?.assets.revision,
      ] as const,
    async () => {
      const asked = query(),
        request = ++latest
      if (!asked) result.value = undefined
      if (!workspace.state || !asked) return
      const params = new URLSearchParams({
        order: asked.order,
        size: String(asked.size),
        page: String(asked.page),
        ...(asked.focus ? { focus: asked.focus } : {}),
        ...(asked.window ? asked.window : {}),
      })
      try {
        const page = await api<AssetPage>(`/api/assets?${params}`)
        if (request !== latest) return
        result.value = page
        failed.value = ''
      } catch (error) {
        if (request === latest)
          failed.value = error instanceof Error ? error.message : String(error)
      }
    },
    { immediate: true },
  )
  return { result, failed }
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
export function useAssetNotices(open: (id: string) => void) {
  const workspace = useWorkspaceStore()
  const assets = useAssets()
  // The last push of each Asset this browser has seen, kept for Assets that go and come back.
  let known: Map<string, number> | undefined
  let instance: string | undefined
  // The Assets each terminal's toast counts, while it shows.
  const counted = new Map<string, Set<string>>()
  watch(
    () => workspace.state?.assets.pushes,
    (pushes) => {
      if (!pushes) return
      // Another instance's Assets are all new to this browser, not newly sent.
      if (workspace.state?.instanceId !== instance) {
        instance = workspace.state?.instanceId
        known = undefined
      }
      const previous = known
      known = new Map(previous)
      for (const push of pushes) known.set(push.id, push.pushedAt)
      if (!previous || !assets.enabled.value) return
      for (const push of pushes) {
        if ((previous.get(push.id) ?? 0) >= push.pushedAt) continue
        const key = `asset:${push.sourceId ?? ''}/${push.windowId ?? ''}`
        const ids = counted.get(key) ?? new Set<string>()
        counted.set(key, ids.add(push.id))
        const count = ids.size
        const place = assets.place({ ...push, origin: 'terminal' })
        notify.info(count > 1 ? t('assets.arrivedMany', { count }) : t('assets.arrived'), {
          id: key,
          description: `${push.title}${place.kind === 'terminal' ? ` · ${place.window}` : ''}`,
          duration: 6000,
          actions: [
            {
              ...toastAction,
              label: t('common.open'),
              onClick: () => open(push.id),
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
