// What the API answers to an error: a status, what happened, and a code when the page says it in its
// own language. Any error not named here failed on the server: it is logged, never described to the
// caller.
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { AssetConflict } from '../asset-records.ts'
import { Refused } from '../automation/refused.ts'
import { BackgroundError } from '../backgrounds.ts'
import { LiveApiError } from '../live-api.ts'
import { LiveError } from '../live.ts'
import { LayoutConflict } from '../model.ts'
import { RequestError } from '../errors.ts'
import { OriginPreviewError } from '../origin-preview.ts'
import { RecordingError } from '../recording.ts'

export function answerError(error: Error, c: Context) {
  const answer = (status: ContentfulStatusCode, details: object = {}) =>
    c.json({ error: error.message, ...details }, status)
  if (error instanceof HTTPException) return answer(error.status as ContentfulStatusCode)
  if (error instanceof RequestError) return answer(error.status)
  if (error instanceof BackgroundError) return answer(error.status)
  if (error instanceof AssetConflict)
    return answer(409, { code: 'asset-conflict', paths: error.paths })
  if (error instanceof LayoutConflict)
    return answer(409, { error: 'Layout changed on another device', code: 'layout-conflict' })
  if (error instanceof RecordingError || error instanceof LiveError)
    return answer(409, { code: error.reason })
  if (error instanceof Refused)
    return answer(error.reason === 'automation-target-not-found' ? 404 : 409, {
      code: error.reason,
    })
  if (error instanceof LiveApiError)
    return answer(502, { code: 'live-refused', status: error.status })
  if (error instanceof OriginPreviewError)
    return answer(error.code === 'origin-preview-unavailable' ? 404 : 502, { code: error.code })
  if (error instanceof z.ZodError) {
    const issues = error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    return answer(400, { error: issues.join('; ') })
  }
  console.error(error)
  return answer(500, { error: 'Internal server error' })
}
