// Browser files becoming Assets: upload each file, then name them in one Asset.
import type { AssetAssociation, AssetView } from '../../../../shared/assets.ts'
import { ApiError, api, apiContext, apiUpload, segment, type ApiContext } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import type { AssetSource } from './asset-sources.ts'

interface AssetUploadProgress {
  name: string
  transferred: number
  total: number
}

/**
 * Uploads the files, then makes them one Asset (or part of `to`), returning it. Files that would
 * take paths `to` already has are kept as new versions only if `confirmReplace` agrees; declining
 * changes nothing and resolves undefined.
 */
export async function uploadAsset(
  sources: AssetSource[],
  target: {
    to?: string
    confirmReplace?: (paths: string[]) => Promise<boolean>
    description?: string
    association?: AssetAssociation
    canvas?: { canvasId: string; x: number; y: number }
  },
  progress: (value: AssetUploadProgress) => void,
  signal: AbortSignal,
  context: ApiContext = apiContext(),
): Promise<AssetView | undefined> {
  if (!sources.length) throw new Error(t('assets.empty'))
  const total = sources.reduce((sum, source) => sum + source.file.size, 0)
  let done = 0
  const files: Array<{ path: string; hash: string }> = []
  for (const source of sources) {
    const uploaded = await apiUpload<{ hash: string }>(
      `/api/blobs?size=${source.file.size}`,
      source.file,
      (loaded) => progress({ name: source.path, transferred: done + loaded, total }),
      signal,
      context,
    )
    done += source.file.size
    files.push({ path: source.path, hash: uploaded.hash })
  }
  progress({ name: sources.at(-1)!.path, transferred: total, total })
  if (!target.to) {
    const body = JSON.stringify({
      files,
      ...(target.description ? { description: target.description } : {}),
      ...(target.association ? { association: target.association } : {}),
      ...(target.canvas ? { canvas: target.canvas } : {}),
    })
    return api<AssetView>('/api/assets', { method: 'POST', body, signal }, context)
  }
  // The uploaded content is held on the server, so a confirmed replace sends only the names again.
  const add = (replace: boolean) =>
    api<{ asset: AssetView }>(
      `/api/assets/${segment(target.to!)}/files`,
      { method: 'POST', body: JSON.stringify({ files, ...(replace ? { replace } : {}) }), signal },
      context,
    ).then((result) => result.asset)
  try {
    return await add(false)
  } catch (reason) {
    const paths =
      reason instanceof ApiError && reason.status === 409
        ? (reason.body as { paths?: string[] } | undefined)?.paths
        : undefined
    if (!paths?.length || !target.confirmReplace) throw reason
    return (await target.confirmReplace(paths)) ? await add(true) : undefined
  }
}
