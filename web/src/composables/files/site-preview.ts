// The site preview: an Asset's site runs on a preview origin of its own, one subdomain per Asset.
// Its boot page keeps one ZIP of the site and its service worker serves every request from it, so
// the site works while Canvas is open and after it closes. This page hands the ZIP over once per
// version and only says which Asset to show and where the site is.
import { computed, ref, shallowReactive, watch, type Ref } from 'vue'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { sitePreviewBoot } from '../../../../shared/site-preview.ts'
import { apiContext, apiFetch, segment } from '../../api/api.ts'
import { assetFileName, type AssetView } from '../../../../shared/assets.ts'
import { assetLabel, downloadAsset } from './assets.ts'
import { reportDownloadError } from './downloads.ts'
import { downloadMedia } from './media.ts'
import { activeInstance } from '../instances/instances.ts'
import { useRetainedFrame } from './retained-frame.ts'
import {
  connectSite,
  type SitePayload,
  type SiteSession,
  type SiteState,
} from './site-connection.ts'
import {
  listSite,
  maxSiteBytes,
  maxSiteFiles,
  SiteArchiveError,
  siteLabel,
  siteLayout,
  siteOrigin,
  sitePlan,
  siteVersion,
} from '../../utils/files/site-preview.ts'

const template = import.meta.env.VITE_CANVAS_SITE_PREVIEW as string | undefined
/** A frontend built without a preview origin, or not served securely, has no site preview. */
export const sitePreviewAvailable = window.isSecureContext && !!siteOrigin(template, 'a'.repeat(32))

/** Whether an Asset is a site this browser can preview. */
export const assetSite = (asset: Pick<AssetView, 'files'>) =>
  sitePreviewAvailable ? sitePlan(asset.files.map((file) => file.path)) : undefined

const sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'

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

/** `bytes` in order, as the stream the transfer reads them from. */
function streamOf(bytes: Uint8Array, step = 1 << 20): ReadableStream<Uint8Array> {
  let at = 0
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close()
      controller.enqueue(bytes.slice(at, (at += step)))
    },
  })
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
  const entries = await listSite(bytes)
  const layout = siteLayout(entries.map((entry) => entry.name))
  if (!layout) throw new SiteArchiveError('empty')
  const prefix = layout.root ? `${layout.root}/` : ''
  return {
    manifest: {
      version,
      title,
      kind: 'archive',
      root: layout.root,
      entry: layout.entry,
      total: bytes.length,
      files: entries.map((entry) => ({
        path: entry.name.slice(prefix.length),
        entry: entry.name,
        size: entry.size,
      })),
    },
    // The ZIP travels exactly as it came; the worker inflates each file as it is asked for.
    open: async () => ({ body: streamOf(bytes), size: bytes.length }),
  }
}

const sessions = shallowReactive(new Map<string, SiteSession>())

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
        sessions.set(
          current.key,
          connectSite(frame, shell, current, (asset) =>
            prepareSite(asset, assetLabel(asset), context),
          ),
        )
        return () => {
          sessions.get(current.key)?.dispose()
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
    (value) => value?.[0]?.update(value[1], value[2]),
  )
  return {
    state: computed<SiteState>(() => session.value?.state.value ?? { status: 'loading' }),
    location: computed(() => session.value?.location.value),
    retry: () => session.value?.retry(),
    back: () => session.value?.back(),
    forward: () => session.value?.forward(),
    reload: () => session.value?.reload(),
    /** The site on its own, served by its worker, with no Canvas page in front of it. */
    newTab() {
      const shell = origin.value?.value
      const current = view()
      if (!shell || !current) return
      // The tab keeps its opener until the site is stored, so the boot page in it can ask this page
      // for the ZIP; the boot page then drops its opener and becomes the site itself.
      const boot = `${shell}${sitePreviewBoot}`
      const popup = window.open(boot, '_blank')
      if (!popup) return
      const context = apiContext()
      const session = connectSite({ contentWindow: popup, src: boot }, shell, current, (asset) =>
        prepareSite(asset, assetLabel(asset), context),
      )
      const stop = watch(session.state, (state) => {
        if (state.status === 'ready') return close()
        // The site could not be prepared: the tab that was opened for it goes back to the dialog.
        if (state.status === 'failed') {
          popup.close()
          close()
        }
      })
      // A tab the person closed before the site showed takes this connection with it.
      const poll = setInterval(() => {
        if (popup.closed) close()
      }, 1000)
      function close() {
        clearInterval(poll)
        stop()
        session.dispose()
      }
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
