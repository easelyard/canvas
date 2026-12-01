import { z } from 'zod'
import type {
  AutomationSettings,
  CliSettings,
  ContentFontSettings,
  GlobalSettings,
} from '../shared/settings.ts'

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
export const cliSchema = z
  .object({
    filePreview: z.boolean(),
    webPreview: z.boolean(),
    assets: z.enum(['none', 'connection', 'all']),
    automation: z.boolean(),
  })
  .strict() satisfies z.ZodType<CliSettings>
/** Bounds keep a mistyped setting from making Canvas unusable; every unit is the one its name says. */
export const automationSchema = z
  .object({
    promptSeconds: z.number().int().min(5).max(3600),
    takeoverIdleMinutes: z.number().int().min(1).max(1440),
    sessionIdleHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 365),
    logRows: z.number().int().min(10).max(10_000),
    logDays: z.number().int().min(1).max(3650),
  })
  .strict() satisfies z.ZodType<AutomationSettings>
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
    cli: cliSchema,
    automation: automationSchema,
  })
  .strict() satisfies z.ZodType<GlobalSettings>
/** A settings change names only what it changes, so devices editing different settings never collide. */
export const settingsPatchSchema = settingsSchema
  .extend({ cli: cliSchema.partial(), automation: automationSchema.partial() })
  .partial()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>
