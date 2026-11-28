import { z } from 'zod'
import type { ContentFontSettings, GlobalSettings } from '../shared/settings.ts'

// Each entry is a family name, not an arbitrary CSS declaration or a URL.
const familyName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N} _+.\-]+$/u, 'Enter one font family name')
export const contentFontSchema = z
  .object({
    ligatures: z.boolean(),
    stack: z
      .array(z.object({ family: familyName }).strict())
      .min(1)
      .max(12)
      .transform((fonts) => {
        const seen = new Set<string>()
        return fonts.filter((font) => {
          const id = font.family.toLowerCase()
          if (seen.has(id)) return false
          seen.add(id)
          return true
        })
      }),
  })
  .strict() satisfies z.ZodType<ContentFontSettings>
export const settingsSchema = z
  .object({
    contentFont: contentFontSchema,
    terminalCell: z
      .object({
        width: z.number().finite().positive().max(128),
        height: z.number().finite().positive().max(128),
      })
      .strict(),
    assetVersionLimit: z.number().int().min(0).max(1000),
  })
  .strict() satisfies z.ZodType<GlobalSettings>
/** A settings change names only what it changes, so devices editing different settings never collide. */
export const settingsPatchSchema = settingsSchema.partial()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>
