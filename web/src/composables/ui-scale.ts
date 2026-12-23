import { computed, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'

export const uiScaleLimits = { min: 75, max: 150 } as const
/** Anything but a number within the limits is 100 %. */
export function readUiScale(stored: string): number {
  const scale = Number(stored)
  return scale >= uiScaleLimits.min && scale <= uiScaleLimits.max ? scale : 100
}

export const uiScale = useLocalStorage<number>('canvas:ui-scale', 100, {
  serializer: { read: readUiScale, write: String },
})
export const uiZoom = computed(() => uiScale.value / 100)

export function initializeUiScale() {
  watch(uiZoom, (zoom) => document.documentElement.style.setProperty('--ui-zoom', String(zoom)), {
    immediate: true,
    flush: 'sync',
  })
}
