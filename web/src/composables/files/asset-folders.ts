// Which folders of which Assets are closed, and which folder an icon view stands in, for this tab:
// every list of the same Asset follows them. The set changes in place, so a fold re-renders only
// the trees that read that folder.
import { computed, reactive, type Ref } from 'vue'
import { folderTrail, type AssetTreeNode } from '../../utils/files/asset-tree.ts'

const closed = reactive(new Set<string>())
const standing = reactive(new Map<string, string>())
// The Asset rows a list has shown: each arrives folded, and after that its fold is the person's.
const arrived = new Set<string>()
const key = (asset: string, folder: string) => `${asset}:${folder}`

export function useAssetFolders() {
  return {
    isOpen: (asset: string, folder: string) => !closed.has(key(asset, folder)),
    /** Sets these folders of one Asset open or closed. */
    setOpen(asset: string, folders: Iterable<[folder: string, open: boolean]>) {
      for (const [folder, open] of folders)
        if (open) closed.delete(key(asset, folder))
        else closed.add(key(asset, folder))
    },
    /**
     * An Asset's row, shown by a list for the first time, starts folded so its files open on a
     * click — unless it is the list's only row, which starts open as a lone folder does in an
     * explorer: a window's Assets open to its one Asset at once. Opening it here reads nothing;
     * only a fold the person opens does.
     */
    arrive(asset: string, root: string, sole = false) {
      if (arrived.has(key(asset, root))) return
      arrived.add(key(asset, root))
      if (!sole) closed.add(key(asset, root))
    },
    /** Folds whole Assets to their one row, or opens every folder in them. */
    setAll(roots: ReadonlyArray<{ asset: string; root: string }>, open: boolean) {
      for (const { asset, root } of roots)
        if (!open) closed.add(key(asset, root))
        else for (const item of [...closed]) if (item.startsWith(`${asset}:`)) closed.delete(item)
    },
    /** The folder an icon view of this Asset shows; the top is the empty key. */
    standing: (asset: string) => standing.get(asset) ?? '',
    stand: (asset: string, folder: string) => standing.set(asset, folder),
  }
}

/**
 * Where an icon view stands among the folders of `nodes`, as a file manager stands in one: the
 * trail down to it, what it shows, and the moves into a folder or up one.
 */
export function useFolderView(nodes: () => readonly AssetTreeNode[], folder: Ref<string>) {
  const trail = computed(() => folderTrail(nodes(), folder.value))
  const shown = computed(() => trail.value.at(-1)?.children ?? nodes())
  const go = (key: string) => (folder.value = key)
  function up() {
    if (!trail.value.length) return false
    go(trail.value.at(-2)?.key ?? '')
    return true
  }
  return { trail, shown, go, up }
}
