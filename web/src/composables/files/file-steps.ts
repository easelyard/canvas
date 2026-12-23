import { computed } from 'vue'
import type { AssetFileView } from '../../../../shared/assets.ts'
import { levelFiles } from '../../utils/files/asset-tree.ts'

/**
 * The files beside the one shown, in its folder and in its tree's order: what its card and its
 * preview step through.
 */
export function useFileSteps(
  files: () => readonly AssetFileView[],
  path: () => string | undefined,
) {
  const siblings = computed(() => levelFiles(files(), path() ?? ''))
  const position = computed(() => siblings.value.findIndex((file) => file.path === path()))
  return {
    position,
    count: computed(() => siblings.value.length),
    /** The previous or the next file, if there is one. */
    beside: (offset: -1 | 1): AssetFileView | undefined => siblings.value[position.value + offset],
  }
}
