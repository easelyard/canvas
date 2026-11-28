import type {
  ContentPane,
  PaneMap,
  WindowContentOpen,
  WindowContentScan,
} from '../../../../shared/window-content'
import { scanContent } from '../../../../shared/content-candidates'
import { mirrorTextWidth, paneContent, windowText } from '../../../../shared/pane-content'
import type { CellMirror } from '../../../../shared/cell-wire'
import { api, apiUrl, requireCurrentApi, type ApiContext } from '../../api/api'
import { presentDownload } from '../../composables/files/downloads'
import { t } from '../../plugins/i18n'

export type ScanFileDestination = {
  canvasId?: string
  anchorId?: string
  position?: { x: number; y: number }
}

/** The screen a window shows in this browser, and the layout token of its painted panes. */
export interface ShownScreen {
  mirror: CellMirror
  layout?: string
}

/**
 * What each pane of a window shows, read from this browser's own mirror. The server supplies
 * only where the panes lie; a layout that changed since this browser painted reads nothing.
 */
export async function readWindowPanes(
  windowPath: string,
  shown: () => ShownScreen | undefined,
  context: ApiContext,
  signal?: AbortSignal,
): Promise<{ panes: ContentPane[]; mirror: CellMirror }> {
  const map = await api<PaneMap>(`${windowPath}/pane-map`, { signal }, context)
  requireCurrentApi(context)
  const screen = shown()
  const panes = screen && screen.layout === map.layout && paneContent(screen.mirror, map)
  if (!screen || !panes) throw new Error(t('panels.scan.layoutChanged'))
  return { panes, mirror: screen.mirror }
}

/** The text of every pane, as the mobile selection sheet shows it. */
export async function readWindowText(
  windowPath: string,
  shown: () => ShownScreen | undefined,
  context: ApiContext,
  signal?: AbortSignal,
) {
  return windowText((await readWindowPanes(windowPath, shown, context, signal)).panes)
}

/** Files and links on a window's screen; only paths its source confirms as regular files remain. */
export async function scanWindow(
  windowPath: string,
  shown: () => ShownScreen | undefined,
  context: ApiContext,
  signal?: AbortSignal,
): Promise<WindowContentScan> {
  const { panes, mirror } = await readWindowPanes(windowPath, shown, context, signal)
  return scanContent(
    panes,
    mirrorTextWidth(mirror),
    async (paths) => {
      const { files } = await api<{ files: Record<string, string> }>(
        `${windowPath}/files/check`,
        { method: 'POST', body: JSON.stringify({ paths }), signal },
        context,
      )
      return new Map(Object.entries(files))
    },
    signal,
  )
}

/** Copy one source file through the server; only API file and download URLs are accepted. */
export async function openWindowFile(
  windowPath: string,
  path: string,
  destination: ScanFileDestination,
  context: ApiContext,
  signal?: AbortSignal,
) {
  const file = await api<WindowContentOpen>(
    `${windowPath}/files/open`,
    { method: 'POST', body: JSON.stringify({ path, ...destination }), signal },
    context,
  )
  const url = apiUrl(file.url, context)
  if (
    !/^api\/(?:downloads\/[^/]+|blobs\/[0-9a-f]{64}\/[^/]+)$/.test(
      url.pathname.slice(new URL(context.base).pathname.length),
    ) ||
    url.search
  )
    throw new Error(t('panels.scan.openFailed'))
  requireCurrentApi(context)
  return file
}

/** A terminal file link names its path on the window's own source; preview it from there. */
export async function previewWindowFile(windowPath: string, path: string, context: ApiContext) {
  await presentDownload(await openWindowFile(windowPath, path, {}, context))
}
