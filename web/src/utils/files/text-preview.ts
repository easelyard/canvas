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

type Decode = (...input: Parameters<TextDecoder['decode']>) => string
interface PreviewState {
  bytes: number
  text: string
  truncated: boolean
}

function checkResponse(response: Response) {
  if (response.status === 401) window.dispatchEvent(new Event('canvas:unauthorized'))
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? t('common.fileUnavailable')
        : t('common.readFailed', { status: response.status }),
    )
}

function textDecoder(): Decode {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  return (...input) => {
    try {
      return decoder.decode(...input)
    } catch {
      throw new BinaryFileError()
    }
  }
}

function isBinary(text: string) {
  return /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u.test(text)
}

async function readPrefix(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  prefix: Uint8Array | undefined,
  decode: Decode,
  state: PreviewState,
  size: number,
) {
  while (state.bytes < textPreviewLimit) {
    const chunk = await reader.read()
    if (chunk.done) break
    const accepted = chunk.value.subarray(0, textPreviewLimit - state.bytes)
    if (prefix && state.bytes < prefix.length)
      prefix.set(accepted.subarray(0, prefix.length - state.bytes), state.bytes)
    state.bytes += accepted.byteLength
    const decoded = decode(accepted, { stream: true })
    if (isBinary(decoded)) throw new BinaryFileError()
    state.text += decoded
    if (
      accepted.byteLength < chunk.value.byteLength ||
      (state.bytes === textPreviewLimit && size > textPreviewLimit)
    ) {
      state.truncated = true
      break
    }
  }
}

async function finishTransportStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  prefix: Uint8Array | undefined,
  bytes: number,
) {
  if (!prefix) return
  let filled = bytes
  while (filled < prefix.length) {
    const chunk = await reader.read()
    if (chunk.done) break
    prefix.set(chunk.value.subarray(0, prefix.length - filled), filled)
    filled += chunk.value.length
  }
  if (transportStream(prefix)) throw new TransportStreamError()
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
  checkResponse(response)
  const reader = response.body?.getReader()
  if (!reader) return { text: '', truncated: false }
  const decode = textDecoder()
  const prefix = /(?<!\.d)\.m?ts$/iu.test(filename) ? new Uint8Array(2 * 204 + 1) : undefined
  const state: PreviewState = { bytes: 0, text: '', truncated: false }
  try {
    await readPrefix(reader, prefix, decode, state, size)
    if (!state.truncated) state.text += decode()
    return { text: state.text, truncated: state.truncated }
  } catch (error) {
    if (!(error instanceof BinaryFileError)) throw error
    // Only inspect binary .ts/.mts files. A packet may fail UTF-8 before the third sync byte arrives.
    await finishTransportStream(reader, prefix, state.bytes)
    throw error
  } finally {
    await reader.cancel().catch(() => {})
  }
}
