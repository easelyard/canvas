// The site preview: an Asset's site runs in a frame on a preview origin of its own, one subdomain
// per Asset, whose shell asks this page for each file the site requests. This page answers only
// with the site's own files, read as the browser reads any of them, so the bytes never pass through
// anyone but this browser, and the site can reach nothing of Canvas: no session, no other file.
import { computed, ref, shallowReactive, watch, type Ref } from 'vue'
import { blobUrl } from '../../../../shared/blob-url'
import { sitePreviewShell } from '../../../../shared/site-preview'
import { apiContext, apiFetch } from '../../api/api'
import { assetFileName, type AssetView } from '../../../../shared/assets'
import { downloadAsset } from './assets'
import { reportDownloadError } from './downloads'
import { downloadMedia } from './media'
import { activeInstance } from '../instances/instances'
import { useRetainedFrame } from './retained-frame'
import { connectSite, type SiteIndex, type SiteSession, type SiteState } from './site-connection'
import {
  maxSiteBytes,
  SiteArchiveError,
  siteLabel,
  siteLayout,
  siteOrigin,
  sitePlan,
  unpackSite,
} from '../../utils/files/site-preview'

const template = import.meta.env.VITE_CANVAS_SITE_PREVIEW as string | undefined
/** A frontend built without a preview origin, or not served securely, has no site preview. */
export const sitePreviewAvailable = window.isSecureContext && !!siteOrigin(template, 'a'.repeat(32))

/** Whether an Asset is a site this browser can preview. */
export const assetSite = (asset: Pick<AssetView, 'files'>) =>
  sitePreviewAvailable ? sitePlan(asset.files.map((file) => file.path)) : undefined

const sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'

/** Reads an Asset's site: its own files, or those of its one archive, unpacked here. */
async function readSite(asset: AssetView, context = apiContext()): Promise<SiteIndex> {
  const plan = sitePlan(asset.files.map((file) => file.path))
  const read = async (file: AssetView['files'][number]) => {
    const name = file.path.slice(file.path.lastIndexOf('/') + 1)
    const response = await apiFetch(
      blobUrl({ hash: file.current.hash, filename: name }),
      {},
      context,
    )
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.arrayBuffer()
  }
  if (plan?.kind === 'files') {
    const prefix = plan.root ? `${plan.root}/` : ''
    return {
      entry: plan.entry,
      files: new Map(
        asset.files
          .filter((file) => file.path.startsWith(prefix))
          .map((file) => [
            file.path.slice(prefix.length),
            {
              size: file.current.size,
              modified: file.current.createdAt,
              read: () => read(file),
            },
          ]),
      ),
    }
  }
  const archive = plan && asset.files.find((file) => file.path === plan.path)
  if (!archive) throw new SiteArchiveError('unreadable')
  // An archive is read whole before it unpacks; one larger than what it may unpack is refused first.
  if (archive.current.size > maxSiteBytes) throw new SiteArchiveError('large')
  const unpacked = await unpackSite(new Uint8Array(await read(archive)))
  const layout = siteLayout([...unpacked.keys()])
  if (!layout) throw new SiteArchiveError('empty')
  const prefix = layout.root ? `${layout.root}/` : ''
  return {
    entry: layout.entry,
    files: new Map(
      [...unpacked]
        .filter(([path]) => path.startsWith(prefix))
        // Each answer transfers its copy; the unpacked bytes stay for the next request. An archive's
        // entries keep no time a listing could trust, so it shows their sizes alone.
        .map(([path, bytes]) => [
          path.slice(prefix.length),
          { size: bytes.length, read: async () => bytes.slice().buffer },
        ]),
    ),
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
      src: `${shell}${sitePreviewShell}`,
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
          connectSite(frame, shell, current, (asset) => readSite(asset, context)),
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
    retry: () => session.value?.retry(),
  }
}

/** Which cards show their site, and from which page, for as long as this page lives. */
const shownSites = shallowReactive(new Map<string, { entry?: string }>())
export function useShownSite(key: () => string) {
  return computed({
    get: () => shownSites.get(key()),
    set: (value) => void (value ? shownSites.set(key(), value) : shownSites.delete(key())),
  })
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
