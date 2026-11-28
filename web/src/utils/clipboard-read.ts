import { NOTE_CLIPBOARD_TYPE } from './notes/note-clipboard'

/** What a paste takes from one clipboard item: plain text, Canvas's own note format, images. */
export interface ClipboardContent {
  text?: string
  note?: string
  files: File[]
}

/**
 * The system clipboard as a paste button reads it. Canvas's own formats travel as web custom
 * formats (`web <type>`); images become files. A browser that cannot read a format leaves it out;
 * one that refuses the read rejects.
 */
export async function clipboardContent(
  items: readonly Pick<ClipboardItem, 'types' | 'getType'>[],
): Promise<ClipboardContent> {
  const content: ClipboardContent = { files: [] }
  for (const item of items)
    for (const type of item.types) {
      if (type === 'text/plain') content.text ??= await (await item.getType(type)).text()
      else if (type === `web ${NOTE_CLIPBOARD_TYPE}`)
        content.note ??= await (await item.getType(type)).text()
      else if (type.startsWith('image/')) {
        const blob = await item.getType(type)
        content.files.push(new File([blob], 'clipboard.png', { type: blob.type }))
      }
    }
  return content
}

/** The clipboard in the shape a paste event carries, so a button takes the editor's paste path. */
export async function readClipboard(): Promise<DataTransfer> {
  const clipboard = navigator.clipboard
  const content = clipboard?.read
    ? await clipboardContent(await clipboard.read())
    : { text: await clipboard.readText(), files: [] }
  const data = new DataTransfer()
  if (content.text !== undefined) data.setData('text/plain', content.text)
  if (content.note !== undefined) data.setData(NOTE_CLIPBOARD_TYPE, content.note)
  for (const file of content.files) data.items.add(file)
  return data
}
