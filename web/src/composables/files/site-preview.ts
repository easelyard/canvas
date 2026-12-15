// The site preview: an Asset's site runs on a preview origin of its own, one subdomain per Asset.
// Its boot page keeps one ZIP of the site and its service worker serves every request from it, so
// the site works while Canvas is open and after it closes. This page hands the ZIP over once per
// version and only says which Asset to show and where the site is.
import {
  computed,
  ref,
  shallowReactive,
  shallowRef,
  triggerRef,
  type ShallowRef,
  watch,
  type Ref,
} from 'vue'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { apiContext, apiFetch, segment } from '../../api/api.ts'
import { assetFileName, type AssetView } from '../../../../shared/assets.ts'
import { assetLabel, downloadAsset } from './assets.ts'
import { reportDownloadError } from './downloads.ts'
import { downloadMedia } from './media.ts'
import { activeInstance } from '../instances/instances.ts'
import { useRetainedFrame } from './retained-frame.ts'
import {
  connectSite,
  openInNewTab,
  prepareSite as prepareArchive,
  sandbox,
  sitePreviewBoot,
  type SitePayload,
  type SiteSession,
  type SiteState,
  maxSiteBytes,
  maxSiteFiles,
  SiteArchiveError,
  siteLabel,
  siteOrigin,
  sitePlan,
  siteVersion,
  supported,
} from '@easelyard/whiteboard/source'

const template = import.meta.env.VITE_CANVAS_WHITEBOARD_ORIGIN as string | undefined
export const sitePreviewAvailable = !!template && supported(template)

/** Whether an Asset is a site this browser can preview. */
export const assetSite = (asset: Pick<AssetView, 'files'>) =>
  sitePreviewAvailable ? sitePlan(asset.files.map((file) => file.path)) : undefined

/** One file of the Asset, as its version holds it. */
async function readFile(
  file: AssetView['files'][number],
  context: ReturnType<typeof apiContext>,
): Promise<ArrayBuffer> {
  const name = file.path.slice(file.path.lastIndexOf('/') + 1)
  const response = await apiFetch(blobUrl({ hash: file.current.hash, filename: name }), {}, context)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.arrayBuffer()
}

/** The length a response declares, when it declares one. */
function lengthOf(response: Response) {
  const length = Number(response.headers.get('content-length'))
  return Number.isSafeInteger(length) && length > 0 ? length : undefined
}

/**
 * Reads an Asset's site as the preview origin takes it: the one ZIP the site travels in, and what it
 * holds. A site of files travels as the Asset's own download; its one archive travels as it is.
 */
async function prepareSite(
  asset: AssetView,
  title: string,
  context = apiContext(),
): Promise<SitePayload> {
  const plan = sitePlan(asset.files.map((file) => file.path))
  if (!plan) throw new SiteArchiveError('unreadable')
  // The same files make the same site; any change to one of them is another version.
  const version = await siteVersion(asset.files.map((file) => `${file.path}\t${file.current.hash}`))
  if (plan.kind === 'files') {
    const prefix = plan.root ? `${plan.root}/` : ''
    const files = asset.files.map((file) => ({
      path: file.path.slice(prefix.length),
      entry: file.path,
      size: file.current.size,
      modified: file.current.createdAt,
    }))
    // A site of files is bounded as an archive is: the origin keeps all of it, and an Asset is not
    // the place to find out what an origin does with more.
    const total = files.reduce((sum, file) => sum + file.size, 0)
    if (files.length > maxSiteFiles || total > maxSiteBytes) throw new SiteArchiveError('large')
    return {
      manifest: {
        version,
        title,
        kind: 'files',
        root: plan.root,
        entry: plan.entry,
        total,
        files,
      },
      // The Asset's own download is the ZIP of exactly these files, under exactly these paths.
      open: async () => {
        const response = await apiFetch(`/api/assets/${segment(asset.id)}/archive`, {}, context)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return { body: response.body, size: lengthOf(response) }
      },
    }
  }
  const archive = asset.files.find((file) => file.path === plan.path)
  if (!archive) throw new SiteArchiveError('unreadable')
  // An archive is read whole to list what it holds, and refused before that when it is too large.
  if (archive.current.size > maxSiteBytes) throw new SiteArchiveError('large')
  const bytes = new Uint8Array(await readFile(archive, context))
  return prepareArchive({ archive: bytes, version, title })
}

const sessions = shallowReactive(new Map<string, ShallowRef<SiteSession<AssetView>>>())

/**
 * Shows an Asset's site in `host`, from `entry` or from the page it opens at. The frame is kept by
 * `key` (useRetainedFrame), so the site keeps its page while the card moves or is maximized.
 */
export function useSitePreview(
  host: Ref<HTMLElement | undefined>,
  view: () =>
    | { key: string; asset: AssetView; entry?: string; title: string; focusable: boolean }
    | undefined,
) {
  // The site's origin, for the Asset it was worked out for.
  const origin = ref<{ id: string; value: string }>()
  watch(
    () => {
      const current = view()?.asset.id
      return current && `${activeInstance.value.base}\n${current}`
    },
    async (id, _previous, onCleanup) => {
      let stale = false
      onCleanup(() => (stale = true))
      if (!id) return
      const [base, asset] = id.split('\n') as [string, string]
      const value = siteOrigin(template, await siteLabel(base, asset))
      if (value && !stale) origin.value = { id, value }
    },
    { immediate: true },
  )
  useRetainedFrame(host, () => {
    const current = view()
    if (!current || origin.value?.id !== `${activeInstance.value.base}\n${current.asset.id}`) return
    const shell = origin.value.value
    return {
      key: current.key,
      src: `${shell}${sitePreviewBoot}`,
      attributes: {
        class: 'site-frame',
        title: current.title,
        tabindex: current.focusable ? '0' : '-1',
        sandbox,
        referrerpolicy: 'no-referrer',
      },
      attach(frame) {
        const context = apiContext()
        const active: ShallowRef<SiteSession<AssetView>> = shallowRef(
          connectSite(
            frame,
            shell,
            { source: current.asset, entry: current.entry },
            (asset) => prepareSite(asset, assetLabel(asset), context),
            () => triggerRef(active),
          ),
        )
        sessions.set(current.key, active)
        return () => {
          active.value.dispose()
          sessions.delete(current.key)
        }
      },
    }
  })
  const session = computed(() => {
    const key = view()?.key
    return key ? sessions.get(key) : undefined
  })
  watch(
    () => {
      const current = view()
      return current && ([session.value, current.asset, current.entry] as const)
    },
    (value) => value?.[0]?.value.update(value[1], value[2]),
  )
  return {
    state: computed<SiteState>(() => session.value?.value.state ?? { status: 'loading' }),
    location: computed(() => session.value?.value.location),
    retry: () => session.value?.value.retry(),
    back: () => session.value?.value.back(),
    forward: () => session.value?.value.forward(),
    reload: () => session.value?.value.reload(),
    /** The site on its own, served by its worker, with no Canvas page in front of it. */
    newTab() {
      const shell = origin.value?.value
      const current = view()
      if (!shell || !current) return
      const context = apiContext()
      openInNewTab(
        shell,
        () => prepareSite(current.asset, assetLabel(current.asset), context),
        current.entry,
      )
    },
  }
}

/** What a site preview offers when it cannot show: the one file, or every file as an archive. */
export function downloadSite(asset: AssetView) {
  const [file, ...rest] = asset.files
  const name = file && assetFileName(file.path)
  void (
    file && !rest.length
      ? downloadMedia(blobUrl({ hash: file.current.hash, filename: name! }), name!)
      : downloadAsset(asset)
  ).catch(reportDownloadError)
}
