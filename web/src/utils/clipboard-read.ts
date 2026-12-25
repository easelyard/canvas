/** What a paste takes from one clipboard item: plain text, the copied HTML, images. */
export interface ClipboardContent {
  text?: string
  html?: string
  files: File[]
}

/**
 * The system clipboard as a paste button reads it. Canvas's own formats ride in the copied HTML
 * (see clipboard-formats), so text and HTML are all a paste needs; images become files. One that
 * refuses the read rejects.
 */
export async function clipboardContent(
  items: readonly Pick<ClipboardItem, 'types' | 'getType'>[],
): Promise<ClipboardContent> {
  const content: ClipboardContent = { files: [] }
  for (const item of items)
    for (const type of item.types) {
      if (type === 'text/plain') content.text ??= await (await item.getType(type)).text()
      else if (type === 'text/html') content.html ??= await (await item.getType(type)).text()
      else if (type.startsWith('image/')) {
        const blob = await item.getType(type)
        content.files.push(new File([blob], 'clipboard.png', { type: blob.type }))
      }
    }
  return content
}

/** The clipboard in the shape a paste event carries, so a button takes the editor's paste path. */
export async function readClipboard(
  clipboard: Clipboard = navigator.clipboard,
): Promise<DataTransfer> {
  const content = clipboard.read
    ? await clipboardContent(await clipboard.read())
    : { text: await clipboard.readText(), files: [] }
  const data = new DataTransfer()
  if (content.text !== undefined) data.setData('text/plain', content.text)
  if (content.html !== undefined) data.setData('text/html', content.html)
  for (const file of content.files) data.items.add(file)
  return data
}
