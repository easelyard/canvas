import { z } from 'zod'
import { idPattern } from './ids.ts'
import { systemCanvases } from './system-canvases.ts'

export const deviceView = z.object({
  id: z.string().uuid(),
  tab: z.string().uuid(),
  name: z.string().trim().min(1).max(48),
  avatar: z.union([
    z.enum(['letter', 'monitor', 'smartphone', 'laptop', 'tablet']),
    z
      .string()
      .max(16384)
      .regex(/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/u),
  ]),
  canvas: z.union([z.enum(systemCanvases), z.string().regex(idPattern('canvas'))]),
  camera: z.object({ x: z.number(), y: z.number(), zoom: z.number().min(0.08).max(2) }).optional(),
  view: z.literal('paged').optional(),
  page: z.string().max(600).optional(),
  nodeId: z.string().max(500).optional(),
  width: z.number().positive(),
  height: z.number().positive(),
})
export type DeviceView = z.infer<typeof deviceView>
