import { computed, type ComputedRef, type Ref } from 'vue'
import type { Canvas } from '../../../api/types.ts'
import { useBackgroundUrl } from '../../workspace/backgrounds.ts'
import { useMica, type Mica } from '../mica.ts'
import type { CanvasScene } from './scene.ts'

export interface CanvasBackground {
  /** The wallpaper chosen for the canvas shown. */
  image: ComputedRef<Canvas['background']>
  /** Its loaded picture, empty until there is one. */
  url: Readonly<Ref<string>>
  mica: Mica
}

export function useCanvasBackground(scene: CanvasScene): CanvasBackground {
  const { workspace, view, flow } = scene
  const image = computed(() =>
    scene.kind.value === 'custom'
      ? scene.canvas.value?.background
      : workspace.systemBackgrounds[scene.kind.value],
  )
  const opacity = computed(() => (image.value?.opacity ?? 0) * view.micaStrength)
  const { url, material } = useBackgroundUrl(
    () => image.value?.url,
    () => opacity.value > 0,
  )
  const mica = useMica(scene.surface, material, opacity, () => [
    flow.viewport.value,
    scene.nodes.all.value,
  ])
  return { image, url, mica }
}
