import { computed, shallowRef, type Ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { assetFileName, type AssetView } from '../../../../shared/assets.ts'
import { blobUrl } from '../../../../shared/blob-url.ts'

/**
 * The file of an Asset that its card shows, kept in this browser under `key`, and which of its
 * versions. An Asset of one file always shows it.
 */
export function useAssetCard(asset: Ref<AssetView>, key: Ref<string>) {
  const shown = useLocalStorage<string | null>(key, null, {
    writeDefaults: false,
    listenToStorageChanges: false,
  })
  // It holds only for the file it was chosen for, which an update of the Asset can replace.
  const chosen = shallowRef<{ path: string; version: number }>()
  const single = computed(() => asset.value.files.length === 1)
  const file = computed(() =>
    asset.value.files.find((item) => single.value || item.path === shown.value),
  )
  const older = computed(() => {
    const { path, version } = chosen.value ?? {}
    if (path !== file.value?.path) return
    return file.value?.versions.find((item) => item.version === version)
  })
  const version = computed(() => older.value ?? file.value?.current)
  const filename = computed(() => (file.value ? assetFileName(file.value.path) : ''))

  return {
    /** Whether its one file is all the Asset is. */
    single,
    file,
    /** The version shown, and whether it is one chosen in place of the current one. */
    version,
    older: computed(() => !!older.value),
    filename,
    url: computed(() =>
      version.value ? blobUrl({ hash: version.value.hash, filename: filename.value }) : '',
    ),
    /** Shows the file at `path` as it is now; none shows the list of files. */
    show(path: string | null) {
      shown.value = path
      chosen.value = undefined
    },
    /** Shows an older version of the file; none shows the current one. */
    showVersion(version?: number) {
      chosen.value =
        file.value && version !== undefined ? { path: file.value.path, version } : undefined
    },
  }
}
