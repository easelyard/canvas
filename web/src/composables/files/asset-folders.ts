// Which folders of which Assets are closed, and which folder an icon view stands in, for this tab:
// every list of the same Asset follows them.
import { reactive, ref } from 'vue'

const closed = ref(new Set<string>())
const standing = reactive(new Map<string, string>())
const key = (asset: string, folder: string) => `${asset}:${folder}`

export function useAssetFolders() {
  return {
    isOpen: (asset: string, folder: string) => !closed.value.has(key(asset, folder)),
    /** Sets these folders of one Asset open or closed in one change. */
    setOpen(asset: string, folders: Iterable<[folder: string, open: boolean]>) {
      const next = new Set(closed.value)
      for (const [folder, open] of folders)
        if (open) next.delete(key(asset, folder))
        else next.add(key(asset, folder))
      closed.value = next
    },
    /** Folds whole Assets to their one row, or opens every folder in them. */
    setAll(roots: ReadonlyArray<{ asset: string; root: string }>, open: boolean) {
      const next = new Set(closed.value)
      for (const { asset, root } of roots)
        if (!open) next.add(key(asset, root))
        else for (const item of next) if (item.startsWith(`${asset}:`)) next.delete(item)
      closed.value = next
    },
    /** The folder an icon view of this Asset shows; the top is the empty key. */
    standing: (asset: string) => standing.get(asset) ?? '',
    stand: (asset: string, folder: string) => standing.set(asset, folder),
  }
}
