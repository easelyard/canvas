// Assets as the browser shows them: timeline pages, the actions on one, and their notices.
import { computed, shallowRef, watch, type Ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import {
  assetName,
  assetPageSizes,
  assetSize,
  defaultAssetPageSize,
  type AssetAssociation,
  type AssetName,
  type AssetOrder,
  type AssetPage,
  type AssetView,
} from '../../../../shared/assets'
import { api, apiContext, isCurrentApi, segment } from '../../api/api'
import { i18n, t } from '../../plugins/i18n'
import { formatBytes } from '../../utils/files/bytes'
import { useWorkspaceStore } from '../../stores/workspace'
import { useViewStore } from '../../stores/view'
import { downloadMedia } from '../files/media'
import { notify, toastAction } from '../notify'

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

/** An Asset's name as this browser says it. */
export function assetLabel(asset: AssetName | Parameters<typeof assetName>[0]) {
  const name = 'kind' in asset ? asset : assetName(asset)
  return name.kind === 'files' ? t('assets.files', name.count) : name.label
}
/** What an Asset holds, said after its name: the size, and the count unless the name says it. */
export function assetHolding(asset: Pick<AssetView, 'description' | 'files'>) {
  const size = formatBytes(assetSize(asset), i18n.global.n)
  const { kind } = assetName(asset)
  return kind === 'files' || kind === 'file'
    ? size
    : `${t('assets.files', asset.files.length)} · ${size}`
}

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
  /** Assets changed since the Assets page or their terminal's list was last opened. */
  const unread = computed(() => workspace.state?.assets.unread ?? 0)
  /** Moves on with every change to an Asset. */
  const revision = computed(() => workspace.state?.assets.revision ?? 0)
  /**
   * A list on screen keeps what it shows read: a terminal's, or with none the Assets page. Each
   * change that leaves it unread marks it again, so a quick run of arrivals cannot outpace it.
   */
  function keepSeen(window: () => AssetWindow | undefined) {
    watch(
      () => {
        const terminal = window()
        return [
          terminal ? unseen(terminal.sourceId, terminal.windowId) : unread.value > 0,
          revision.value,
        ] as const
      },
      ([due]) => {
        if (due) markSeen(window())
      },
      { immediate: true },
    )
  }
  return { enabled, place, unseen, unread, revision, keepSeen }
}

type AssetWindow = { sourceId: string; windowId: string }
// One mark of each list on its way at a time; a change meanwhile sends one more after it, as the
// mark may have reached the server before that change did.
const marking = new Map<string, boolean>()
function markSeen(terminal: AssetWindow | undefined) {
  const key = terminal ? `${terminal.sourceId}/${terminal.windowId}` : ''
  if (marking.has(key)) return void marking.set(key, true)
  marking.set(key, false)
  void api('/api/asset-seen', { method: 'POST', body: JSON.stringify(terminal ?? {}) })
    .catch(() => {})
    .finally(() => {
      const again = marking.get(key)
      marking.delete(key)
      if (again) markSeen(terminal)
    })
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
 * One timeline page from the server, fetched again when the query changes or any Asset does; no
 * query, no page. The answer names its page, which differs from the one asked for when a focus
 * picked it or the timeline got shorter; asking next for that page, without the focus, is the
 * question already answered.
 */
export function useAssetPage(query: () => AssetPageQuery | undefined) {
  const workspace = useWorkspaceStore()
  const result = shallowRef<AssetPage>()
  const key = (asked: AssetPageQuery) =>
    JSON.stringify([
      asked.order,
      asked.size,
      asked.page,
      asked.focus,
      asked.window,
      workspace.state?.instanceId,
      workspace.state?.assets.revision,
    ])
  let latest = 0,
    answered = ''
  watch(
    () => {
      const asked = query()
      return asked ? key(asked) : ''
    },
    async (current) => {
      const asked = query(),
        request = ++latest
      if (!asked) {
        result.value = undefined
        answered = ''
      }
      if (!workspace.state || !asked || current === answered) return
      const context = apiContext()
      const params = new URLSearchParams({
        order: asked.order,
        size: String(asked.size),
        page: String(asked.page),
        ...(asked.focus ? { focus: asked.focus } : {}),
        ...(asked.window ? asked.window : {}),
      })
      // A page that cannot be read keeps the last one shown; the next change asks again.
      const page = await api<AssetPage>(`/api/assets?${params}`, undefined, context).catch(
        () => undefined,
      )
      if (!page || request !== latest || !isCurrentApi(context)) return
      result.value = page
      answered = key({ ...asked, page: page.page, focus: undefined })
    },
    { immediate: true },
  )
  return { result }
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
  return downloadMedia(`/api/assets/${segment(asset.id)}/archive`, `${assetLabel(asset)}.zip`)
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
          description: `${assetLabel(push.name)}${place.kind === 'terminal' ? ` · ${place.window}` : ''}`,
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
