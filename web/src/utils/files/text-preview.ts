import { t } from '../../plugins/i18n.ts'

export const textPreviewLimit = 1024 * 1024
export class BinaryFileError extends Error {}
export class TransportStreamError extends BinaryFileError {}

/** MPEG-TS sync bytes recur every packet. M2TS adds a four-byte timestamp. */
function transportStream(bytes: Uint8Array) {
  return [188, 192, 204].some((stride) => {
    const start = stride === 192 ? 4 : 0
    return (
      bytes[start] === 0x47 && bytes[start + stride] === 0x47 && bytes[start + stride * 2] === 0x47
    )
  })
}

/** Decode a bounded UTF-8 prefix as plain text, and release the remaining body. */
export async function readTextPreview(
  url: string,
  size: number,
  signal: AbortSignal,
  request: (path: string, init: RequestInit) => Promise<Response> = fetch,
  filename = '',
): Promise<{ text: string; truncated: boolean }> {
  const response = await request(url, { signal })
  if (response.status === 401) window.dispatchEvent(new Event('canvas:unauthorized'))
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? t('common.fileUnavailable')
        : t('common.readFailed', { status: response.status }),
    )
  const reader = response.body?.getReader()
  if (!reader) return { text: '', truncated: false }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const decode = (...input: Parameters<TextDecoder['decode']>) => {
    try {
      return decoder.decode(...input)
    } catch {
      throw new BinaryFileError()
    }
  }
  const prefix = /(?<!\.d)\.m?ts$/iu.test(filename) ? new Uint8Array(2 * 204 + 1) : undefined
  let bytes = 0,
    text = '',
    truncated = false
  try {
    while (bytes < textPreviewLimit) {
      const chunk = await reader.read()
      if (chunk.done) break
      const accepted = chunk.value.subarray(0, textPreviewLimit - bytes)
      if (prefix && bytes < prefix.length)
        prefix.set(accepted.subarray(0, prefix.length - bytes), bytes)
      bytes += accepted.byteLength
      const decoded = decode(accepted, { stream: true })
      if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u.test(decoded))
        throw new BinaryFileError()
      text += decoded
      if (
        accepted.byteLength < chunk.value.byteLength ||
        (bytes === textPreviewLimit && size > textPreviewLimit)
      ) {
        truncated = true
        break
      }
    }
    if (!truncated) text += decode()
    return { text, truncated }
  } catch (error) {
    if (!(error instanceof BinaryFileError)) throw error
    // Only inspect binary .ts/.mts files. A packet may fail UTF-8 before the third sync byte arrives.
    if (prefix) {
      while (bytes < prefix.length) {
        const chunk = await reader.read()
        if (chunk.done) break
        prefix.set(chunk.value.subarray(0, prefix.length - bytes), bytes)
        bytes += chunk.value.length
      }
      if (transportStream(prefix)) throw new TransportStreamError()
    }
    throw error
  } finally {
    await reader.cancel().catch(() => {})
  }
}
