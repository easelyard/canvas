import { z } from 'zod'
import { idPattern, isId } from './ids.ts'
import { canvasZoomLimits } from './canvas-zoom.ts'
import { systemCanvases } from './system-canvases.ts'

export { DEVICE_QUIET_MS } from './device-activity.ts'

const profile = z.object({
  id: z.string().regex(idPattern('device')),
  name: z.string().trim().min(1).max(48),
  avatar: z
    .string()
    .max(65536)
    .regex(/^data:image\/(webp|png);base64,[A-Za-z0-9+/]+={0,2}$/u),
  color: z.string().regex(/^#[\da-f]{6}$/iu),
})
const view = z.object({
  canvas: z.object({
    id: z.union([z.enum(systemCanvases), z.string().regex(idPattern('canvas'))]),
    name: z.string().max(200),
  }),
  camera: z
    .object({
      x: z.number(),
      y: z.number(),
      zoom: z.number().min(canvasZoomLimits.min).max(canvasZoomLimits.max),
    })
    .optional(),
  card: z
    .object({
      id: z.string(),
      kind: z.enum(['terminal', 'note', 'asset']),
      name: z.string().max(500).optional(),
    })
    .refine(({ id, kind }) => isId(kind, id))
    .optional(),
  width: z.number().positive(),
  height: z.number().positive(),
})
/** Each event stream receives its own key. The first report and profile edits carry an avatar. */
export const deviceReport = z.object({
  pageKey: z.uuid(),
  profile: profile.optional(),
  view: view.nullable(),
  interaction: z.boolean().optional(),
  hidden: z.boolean().optional(),
  sequence: z.number().int().positive().optional(),
})
export type DeviceReport = z.infer<typeof deviceReport>
export type DeviceProfile = z.infer<typeof profile>
export interface DeviceView extends z.infer<typeof view> {
  /** Server time of the last interaction, zero when this view has only been observed. */
  activeAt: number
}
export interface DeviceActivity extends DeviceView {
  id: number
  startedAt: number
}
export interface DeviceSummary extends DeviceProfile {
  /** One visible view per canvas, most recently used first. */
  views: DeviceView[]
  /** The three most recent time windows, each with its last target. */
  recent: DeviceActivity[]
  positions: DeviceView[]
  oldestId?: number
}
export interface DeviceEvent {
  pageKey: string
  /** Empty avatars are unchanged since the previous event on this stream. */
  devices: DeviceSummary[]
}
export interface DeviceHistory {
  items: DeviceActivity[]
  next?: number
}
