import { onScopeDispose, ref } from 'vue'
import { useFileDialog } from '@vueuse/core'
import type { AssetAssociation, AssetView } from '../../../../shared/assets.ts'
import { t } from '../../plugins/i18n.ts'
import { readAssetSources } from '../../utils/files/asset-sources.ts'
import { uploadAsset } from '../../utils/files/asset-upload.ts'
import { errorMessage } from '../notify.ts'
import { confirmAssetReplace } from './dialogs.ts'

/**
 * Files a person chooses or drops on a list, uploaded one Asset at a time. An upload belongs to
 * the list that shows its progress and is cancelled with it.
 */
export function useAssetUploads(association: () => AssetAssociation | undefined) {
  const progress = ref<{ name: string; transferred: number; total: number }>()
  const failure = ref('')
  let current: AbortController | undefined

  async function upload(files: File[] | DataTransfer, to?: AssetView) {
    if (current) return
    const { signal } = (current = new AbortController())
    failure.value = ''
    try {
      const sources = await readAssetSources(files)
      const owner = association()
      progress.value = { name: '', transferred: 0, total: 1 }
      await uploadAsset(
        sources,
        to
          ? { to: to.id, confirmReplace: confirmAssetReplace }
          : { ...(owner ? { association: owner } : {}) },
        (value) => (progress.value = value),
        signal,
      )
    } catch (reason) {
      const message = errorMessage(reason)
      if (!signal.aborted) failure.value = message.startsWith('assets.') ? t(message) : message
    } finally {
      current = undefined
      progress.value = undefined
    }
  }
  /** Cancels the upload, or dismisses why the last one failed. */
  function cancel() {
    if (current) current.abort()
    else failure.value = ''
  }
  onScopeDispose(() => current?.abort())

  const pickers = {
    files: useFileDialog({ multiple: true, reset: true }),
    folder: useFileDialog({ directory: true, reset: true }),
  }
  let target: AssetView | undefined
  for (const picker of Object.values(pickers))
    picker.onChange((chosen) => chosen?.length && void upload([...chosen], target))
  /** Asks for files, for a new Asset or `to` add to one. */
  function choose(kind: keyof typeof pickers, to?: AssetView) {
    target = to
    pickers[kind].open()
  }
  function drop(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    void upload(event.dataTransfer)
  }
  return { progress, failure, choose, drop, cancel }
}
