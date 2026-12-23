import { ApiError } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'

/** A refused request, said in this browser's language where the server names why by a code. */
export function refusal(reason: unknown, messages: Record<string, string>) {
  const code = reason instanceof ApiError && (reason.body as { code?: string } | undefined)?.code
  return code && messages[code] ? new Error(t(messages[code])) : reason
}
