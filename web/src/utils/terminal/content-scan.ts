import type {
  ContentPane,
  PaneMap,
  WindowContentOpen,
  WindowContentScan,
} from '../../../../shared/window-content.ts'
import { scanContent } from '../../../../shared/content-candidates.ts'
import { mirrorTextWidth, paneContent, windowText } from '../../../../shared/pane-content.ts'
import type { CellMirror } from '../../../../shared/cell-wire.ts'
import { api, apiUrl, requireCurrentApi, type ApiContext } from '../../api/api.ts'
import { presentDownload } from '../../composables/files/downloads.ts'
import { t } from '../../plugins/i18n.ts'

/** The screen a window shows in this browser, and the layout token of its painted panes. */
export interface ShownScreen {
  mirror: CellMirror
  layout?: string
}

const PAINT_WAIT_FRAMES = 12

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
  // A busy terminal may not have painted its newest frame yet: wait a few frames for it.
  for (let frame = 0; ; frame++) {
    const screen = shown()
    const panes = screen && screen.layout === map.layout && paneContent(screen.mirror, map)
    if (screen && panes) return { panes, mirror: screen.mirror }
    if (frame >= PAINT_WAIT_FRAMES || signal?.aborted)
      throw new Error(t('panels.scan.layoutChanged'))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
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

/** Files and links on a window's screen; only paths its connection confirms as regular files remain. */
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

/** Stage one connection file as a temporary preview; only its download URL is accepted. */
export async function openWindowFile(
  windowPath: string,
  path: string,
  context: ApiContext,
  signal?: AbortSignal,
) {
  const file = await api<WindowContentOpen>(
    `${windowPath}/files/open`,
    { method: 'POST', body: JSON.stringify({ path }), signal },
    context,
  )
  const url = apiUrl(file.url, context)
  if (
    !/^api\/downloads\/[^/]+$/.test(url.pathname.slice(new URL(context.base).pathname.length)) ||
    url.search
  )
    throw new Error(t('panels.scan.openFailed'))
  requireCurrentApi(context)
  return file
}

/** A terminal file link names its path on the window's own connection; preview it from there. */
export async function previewWindowFile(windowPath: string, path: string, context: ApiContext) {
  await presentDownload(await openWindowFile(windowPath, path, context))
}
