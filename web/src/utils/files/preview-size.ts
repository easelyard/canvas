import type { FilePreview } from './file-preview.ts'
import type { Size } from './image-zoom.ts'
import { castControlBar } from './cast.ts'

const border = 2
const header = 45 // with its divider, as the stepper's bar
/** What is round a picture: the padding of its stage, and the frame of its viewer. */
const stage = 18
const stepperBar = 45

/**
 * The preview dialog's size: a file with a size of its own (a picture, a video, a recording) takes
 * it, scaled down to fit; what holds only a sentence is small; anything else fills what it may.
 */
export function previewSize(shown: {
  viewport: Size
  kind: FilePreview | 'site'
  natural?: Size
  failed: boolean
  /** A touch header leaves the stepper a bar of its own under the content. */
  stepper: boolean
}): Size {
  const { viewport, kind, natural, failed } = shown
  const narrow = viewport.width <= 600
  const width = Math.max(1, Math.min(1000, viewport.width - (narrow ? 12 : 32)))
  const height = Math.max(1, Math.min(800, viewport.height - (narrow ? 24 : 48)))
  const within = (size: Size) => ({
    width: Math.min(width, size.width),
    height: Math.min(height, size.height),
  })
  if (kind === 'file' || (failed && ['image', 'video', 'cast'].includes(kind)))
    return within({ width: 480, height: 200 })
  if (kind === 'audio') return within({ width: 560, height: 160 })
  if (!natural) return { width, height }
  // A picture's zoom bar floats over it; a recording's controls lie under it and do not scale.
  const controls = kind === 'cast' ? castControlBar : 0
  const sides = border + stage
  const chrome = sides + header + (shown.stepper ? stepperBar : 0) + controls
  const picture = { width: natural.width, height: Math.max(1, natural.height - controls) }
  const scale = Math.min(
    1,
    Math.max(1, width - sides) / picture.width,
    Math.max(1, height - chrome) / picture.height,
  )
  return within({
    width: Math.max(300, picture.width * scale + sides),
    height: Math.max(126, picture.height * scale + chrome),
  })
}
