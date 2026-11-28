/**
 * Canvas's own clipboard formats (a note with its files, a whole Asset) travel inside the copied
 * HTML: one hidden attribute holds them all, beside the same text as `text/plain`. Unlike custom
 * MIME types, HTML survives every system clipboard (Android's included), so a paste event and a
 * paste button both find it; other apps see only the text.
 */
const ATTRIBUTE = 'data-canvas-clipboard'
const carried = new RegExp(`${ATTRIBUTE}="([A-Za-z0-9+/=]*)"`, 'u')

function encode(value: string) {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}
function decode(value: string) {
  const binary = atob(value)
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
}
const escape = (text: string) =>
  text.replace(
    /[&<>"]/gu,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!,
  )

/** The copied text as HTML, carrying Canvas's formats. */
export function clipboardHtml(text: string, formats: Record<string, string>): string {
  return `<span ${ATTRIBUTE}="${encode(JSON.stringify(formats))}">${escape(text).replace(/\r?\n/gu, '<br>')}</span>`
}

/** One of Canvas's formats from a paste or a drop: its own type, else the copied HTML. */
export function clipboardFormat(
  data: Pick<DataTransfer, 'types' | 'getData'> | null | undefined,
  type: string,
): string | undefined {
  if (!data) return
  if ([...data.types].includes(type)) return data.getData(type)
  const match = carried.exec(data.getData('text/html') || '')
  if (!match) return
  try {
    const formats = JSON.parse(decode(match[1]!)) as unknown
    const value =
      formats && typeof formats === 'object' && (formats as Record<string, unknown>)[type]
    return typeof value === 'string' ? value : undefined
  } catch {
    return
  }
}
