// The site preview: an Asset's site runs in a frame on a preview origin of its own, one subdomain
// per Asset, whose shell asks this page for each file the site requests. This page answers only
// with the site's own files, read as the browser reads any of them, so the bytes never pass through
// anyone but this browser, and the site can reach nothing of Canvas: no session, no other file.
import { computed, ref, shallowReactive, shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import { blobUrl } from '../../../../shared/blob-url'
import {
  sitePreviewReady,
  sitePreviewShell,
  type SitePreviewAnswer,
  type SitePreviewInit,
  type SitePreviewPageMessage,
  type SitePreviewShellMessage,
} from '../../../../shared/site-preview'
import { apiContext, apiFetch } from '../../api/api'
import { assetFileName, type AssetView } from '../../../../shared/assets'
import { downloadAsset } from './assets'
import { reportDownloadError } from './downloads'
import { downloadMedia } from './media'
import { activeInstance } from '../instances/instances'
import { useRetainedFrame } from './retained-frame'
import {
  resolveSitePath,
  SiteArchiveError,
  siteContentType,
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

export type SiteFailure = 'blocked' | 'timeout' | 'large' | 'unreadable' | 'empty'
export type SiteState =
  { status: 'loading' | 'ready' } | { status: 'failed'; reason: SiteFailure; detail?: string }

/** How long the shell may take to load and to start its service worker. */
const SHELL_MS = 20_000
const sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'

/** The files a site has, each under its path in the site, and the page it opens at. */
interface SiteIndex {
  entry: string
  files: Map<string, () => Promise<ArrayBuffer>>
}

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
          .map((file) => [file.path.slice(prefix.length), () => read(file)]),
      ),
    }
  }
  const archive = plan && asset.files.find((file) => file.path === plan.path)
  if (!archive) throw new SiteArchiveError('unreadable')
  const unpacked = await unpackSite(new Uint8Array(await read(archive)))
  const layout = siteLayout([...unpacked.keys()])
  if (!layout) throw new SiteArchiveError('empty')
  const prefix = layout.root ? `${layout.root}/` : ''
  return {
    entry: layout.entry,
    files: new Map(
      [...unpacked]
        .filter(([path]) => path.startsWith(prefix))
        // Each answer transfers its copy; the unpacked bytes stay for the next request.
        .map(([path, bytes]) => [path.slice(prefix.length), async () => bytes.slice().buffer]),
    ),
  }
}

/** A path as an address: each segment encoded, so any file name survives as one. */
const address = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/** One shell's connection: it lives as long as its frame, through remounts and maximize. */
interface SiteSession {
  state: ShallowRef<SiteState>
  update(asset: AssetView, entry: string | undefined): void
  dispose(): void
}

function connect(
  frame: HTMLIFrameElement,
  origin: string,
  first: { asset: AssetView; entry?: string },
): SiteSession {
  const state = shallowRef<SiteState>({ status: 'loading' })
  const context = apiContext()
  let asset = first.asset,
    entry = first.entry,
    port: MessagePort | undefined,
    site: Promise<SiteIndex> | undefined
  // Read once per version of the Asset; a failed read is tried again by the next request.
  const index = () =>
    (site ??= readSite(asset, context).catch((error) => {
      site = undefined
      throw error
    }))
  const fail = (reason: SiteFailure, detail?: string) => {
    clearTimeout(timer)
    state.value = { status: 'failed', reason, ...(detail ? { detail } : {}) }
  }
  const timer = setTimeout(() => fail('timeout'), SHELL_MS)
  const send = (message: SitePreviewPageMessage, transfer: Transferable[] = []) =>
    port?.postMessage(message, transfer)

  async function answer(id: number, path: string) {
    let reply: SitePreviewAnswer
    try {
      const { files } = await index()
      const found = resolveSitePath(path, (name) => files.has(name))
      if (!found) reply = { status: 404 }
      else if ('redirect' in found) reply = { status: 302, location: found.redirect }
      else {
        const body = await files.get(found.path)!()
        reply = { status: 200, contentType: siteContentType(found.path), body }
      }
    } catch {
      reply = { status: 503 }
    }
    send({ type: 'response', id, ...reply }, reply.body ? [reply.body] : [])
  }
  function receive({ data }: MessageEvent) {
    const message = data as SitePreviewShellMessage
    if (message?.type === 'ready') {
      clearTimeout(timer)
      state.value = { status: 'ready' }
    } else if (message?.type === 'blocked')
      fail('blocked', typeof message.reason === 'string' ? message.reason.slice(0, 300) : '')
    else if (
      message?.type === 'fetch' &&
      Number.isSafeInteger(message.id) &&
      typeof message.path === 'string'
    )
      void answer(message.id, message.path)
  }
  // Only this frame's shell, on its own origin, gets a port: a frame that loads again gets a new one.
  async function ready(event: MessageEvent) {
    if (
      event.source !== frame.contentWindow ||
      event.origin !== origin ||
      event.data?.type !== sitePreviewReady
    )
      return
    let start: string
    try {
      start = entry ?? (await index()).entry
    } catch (error) {
      return fail(error instanceof SiteArchiveError ? error.reason : 'unreadable')
    }
    port?.close()
    const channel = new MessageChannel()
    port = channel.port1
    port.onmessage = receive
    frame.contentWindow?.postMessage(
      { type: 'canvas-site:init', entry: address(start) } satisfies SitePreviewInit,
      origin,
      [channel.port2],
    )
  }
  window.addEventListener('message', ready)
  return {
    state,
    update(next, page) {
      if (next.updatedAt !== asset.updatedAt) {
        asset = next
        site = undefined
        if (page === entry) send({ type: 'reload' })
      }
      if (page !== entry)
        void index()
          .then((read) => send({ type: 'open', entry: address(page ?? read.entry) }))
          .catch(() => {})
      entry = page
    },
    dispose() {
      clearTimeout(timer)
      window.removeEventListener('message', ready)
      port?.close()
    },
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
    | { key: string; asset: AssetView; entry?: string; attributes: Record<string, string> }
    | undefined,
) {
  const origin = ref<{ id: string; value: string }>()
  watch(
    () => {
      const current = view()?.asset.id
      return current && `${activeInstance.value.base}\n${current}`
    },
    async (id) => {
      if (!id) return
      const [base, asset] = id.split('\n') as [string, string]
      const value = siteOrigin(template, await siteLabel(base, asset))
      if (value) origin.value = { id, value }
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
      attributes: { ...current.attributes, sandbox, referrerpolicy: 'no-referrer' },
      attach(frame) {
        sessions.set(current.key, connect(frame, shell, current))
        return () => {
          sessions.get(current.key)?.dispose()
          sessions.delete(current.key)
        }
      },
    }
  })
  watch(
    () => {
      const current = view()
      return current && ([sessions.get(current.key), current.asset, current.entry] as const)
    },
    (value) => value?.[0]?.update(value[1], value[2]),
  )
  return computed<SiteState>(() => {
    const key = view()?.key
    return (key && sessions.get(key)?.state.value) || { status: 'loading' }
  })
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
