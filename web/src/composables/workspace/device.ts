import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { newId, idDigits } from '../../../../shared/ids.ts'
import type { DeviceProfile } from '../../../../shared/presence.ts'
import { browserHints, mobileDevice } from '../mobile-layout.ts'

const hints = browserHints()
const ua = hints.userAgent
const mobile = mobileDevice(hints)
const system =
  mobile ||
  hints.userAgentData?.platform ||
  ua.match(/Windows|Macintosh|Linux/)?.[0]?.replace('Macintosh', 'macOS')
const browser = /Edg/.test(ua)
  ? 'Edge'
  : /Firefox|FxiOS/.test(ua)
    ? 'Firefox'
    : /Chrome|CriOS/.test(ua)
      ? 'Chrome'
      : /Safari/.test(ua)
        ? 'Safari'
        : ''
export const devicePresets = !mobile
  ? ['monitor', 'laptop', 'tablet', 'smartphone', 'letter']
  : [
      ...(['iPad', 'Android Tablet'].includes(mobile)
        ? ['tablet', 'smartphone']
        : ['smartphone', 'tablet']),
      'laptop',
      'monitor',
      'letter',
    ]

export const avatarColors = ['#EBA879', '#DA788C', '#A98ADC', '#70A6E5', '#69BDAE', '#54637A']

// Decode the four bundled Lucide glyphs once. Recolouring the mask stays synchronous while dragging.
declare const __CANVAS_DEVICE_ICONS__: Record<string, string>
const icons = Object.fromEntries(
  await Promise.all(
    Object.entries(__CANVAS_DEVICE_ICONS__).map(async ([name, body]) => {
      const image = new Image()
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24">${body}</svg>`
      image.src = 'data:image/svg+xml,' + encodeURIComponent(svg)
      await image.decode()
      return [name, image] as const
    }),
  ),
)

function surface() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  return canvas.getContext('2d')!
}

function foreground(color: string) {
  // Choose the higher WCAG contrast against the selected sRGB background.
  const [r, g, b] = color
    .slice(1)
    .match(/../g)!
    .map((pair) => {
      const c = parseInt(pair, 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff'
}

const graphemes = new Intl.Segmenter()
export function presetAvatar(preset: string, name: string, color: string) {
  const ctx = surface()
  ctx.fillStyle = foreground(color)
  if (preset === 'letter') {
    const initial = graphemes.segment(name.trim()).containing(0)?.segment.toUpperCase() || 'C'
    ctx.font = '600 72px system-ui'
    ctx.textAlign = 'center'
    const metrics = ctx.measureText(initial)
    ctx.fillText(
      initial,
      64,
      64 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2,
      88,
    )
  } else {
    ctx.drawImage(icons[preset], 28, 28)
    ctx.globalCompositeOperation = 'source-in'
    ctx.fillRect(0, 0, 128, 128)
  }
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 128, 128)
  return ctx.canvas.toDataURL()
}

export async function photoAvatar(file: File) {
  if (file.size > 8 * 1024 * 1024) throw new Error()
  const image = await createImageBitmap(file)
  const ctx = surface()
  const size = Math.min(image.width, image.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    image,
    (image.width - size) / 2,
    (image.height - size) / 2,
    size,
    size,
    0,
    0,
    128,
    128,
  )
  image.close()
  const src = ctx.canvas.toDataURL('image/webp', 0.9)
  if (src.length > 65536) throw new Error()
  return src
}

export const deviceSettings = useLocalStorage('canvas:device-profile', {
  id: newId('device', crypto.getRandomValues(new Uint8Array(idDigits))),
  name: [browser, system].filter(Boolean).join(' · ') || 'Canvas',
  color: avatarColors[0],
  preset: devicePresets[0],
  avatar: '',
  photo: '',
})
const profile = deviceSettings.value
if (!profile.avatar && profile.preset !== 'photo')
  profile.avatar = presetAvatar(profile.preset, profile.name, profile.color)

// Only the selected bitmap leaves this browser. Keep the last upload for the picker.
export const device = computed<DeviceProfile>(() => {
  const { id, name, color, avatar, preset, photo } = deviceSettings.value
  return { id, name, color, avatar: preset === 'photo' ? photo : avatar }
})
