import { computed } from 'vue'
import { clampZoom, type ZoomRange } from '../utils/zoom/zoom-steps.ts'
import { createSharedComposable, useMediaQuery, useLocalStorage } from '@vueuse/core'

export type InputMode = 'auto' | 'touch' | 'keyboard'
export const inputMode = useLocalStorage<InputMode>('canvas:input-mode', 'auto', {
  serializer: {
    read: (value) => (value === 'touch' || value === 'keyboard' ? value : 'auto'),
    write: (value) => value,
  },
})

export interface MobileCapabilities {
  coarsePointer: boolean
  noHover: boolean
  touchPoints: number
  userAgent?: string
  platform?: string
  userAgentData?: { mobile?: boolean; platform?: string }
}

/** Browser hints also provide a default device avatar, independent of layout preferences. */
export function mobileDevice({
  userAgent = '',
  userAgentData,
  platform,
  touchPoints,
}: Pick<MobileCapabilities, 'userAgent' | 'userAgentData' | 'platform' | 'touchPoints'>) {
  if (
    /iPad/i.test(userAgent) ||
    (platform === 'MacIntel' && touchPoints > 1 && !userAgentData?.platform)
  )
    return 'iPad'
  if (/iPhone|iPod/i.test(userAgent) || userAgentData?.platform === 'iOS') return 'iPhone'
  if (/Android/i.test(userAgent) || userAgentData?.platform === 'Android')
    return userAgentData?.mobile || /Mobile/i.test(userAgent) ? 'Android' : 'Android Tablet'
  if (userAgentData?.mobile) return 'Mobile'
}

export function isMobileLayout(
  capabilities: MobileCapabilities,
  mode: InputMode = 'auto',
): boolean {
  if (mode === 'touch') return true
  if (mode === 'keyboard') return false
  return (
    capabilities.touchPoints > 0 &&
    (!!mobileDevice(capabilities) || (capabilities.coarsePointer && capabilities.noHover))
  )
}

export function browserHints() {
  const device = navigator as Navigator & Pick<MobileCapabilities, 'userAgentData'>
  return {
    touchPoints: device.maxTouchPoints,
    userAgent: device.userAgent,
    platform: device.platform,
    userAgentData: device.userAgentData,
  }
}

export const useMobileLayout = createSharedComposable(() => {
  const coarse = useMediaQuery('(pointer: coarse)')
  const noHover = useMediaQuery('(hover: none)')
  return computed(() =>
    isMobileLayout(
      {
        coarsePointer: coarse.value,
        noHover: noHover.value,
        ...browserHints(),
      },
      inputMode.value,
    ),
  )
})

export interface CanvasViewport {
  x: number
  y: number
  zoom: number
}
export interface TouchPosition {
  x: number
  y: number
}
export function touchViewport(
  viewport: CanvasViewport,
  start: TouchPosition,
  current: TouchPosition,
  startDistance: number,
  currentDistance: number,
  limits: ZoomRange,
): CanvasViewport {
  const zoom =
    startDistance > 0
      ? clampZoom((viewport.zoom * currentDistance) / startDistance, limits)
      : viewport.zoom
  const scale = zoom / viewport.zoom
  return {
    zoom,
    x: current.x - (start.x - viewport.x) * scale,
    y: current.y - (start.y - viewport.y) * scale,
  }
}
