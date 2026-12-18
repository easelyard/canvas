import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { JSONContent } from '@tiptap/core'
import { divider, markdownLines, sectionText } from '../../../../shared/sections.ts'
import type { Attachment } from '../../api/types.ts'

import {
  attachmentToken,
  attachmentTokens as attachmentPattern,
} from '../../../../shared/attachment.ts'
export { attachmentToken }

export const NOTE_LIMIT = 200_000
export const noteTask = /^- \[([ xX])\] /u

export function noteProgress(content: string) {
  if (!content.includes('- [')) return
  const plain = markdownLines()
  let done = 0,
    total = 0
  for (const line of content.split('\n')) {
    const match = plain(line) && noteTask.exec(line)
    if (!match) continue
    total++
    if (match[1] !== ' ') done++
  }
  if (total) return { value: (done / total) * 100 }
}

/** Plain paragraphs and atomic references keep note storage independent of editor internals. */
export function noteDocument(content: string): JSONContent {
  return {
    type: 'doc',
    content: content.split('\n').map((line) => {
      if (line === divider) return { type: 'noteDivider' }
      const nodes: JSONContent[] = []
      let position = 0
      for (const match of line.matchAll(attachmentPattern)) {
        if (match.index > position)
          nodes.push({ type: 'text', text: line.slice(position, match.index) })
        nodes.push({ type: 'noteAttachment', attrs: { id: match[1] } })
        position = match.index + match[0].length
      }
      if (position < line.length) nodes.push({ type: 'text', text: line.slice(position) })
      return { type: 'paragraph', ...(nodes.length ? { content: nodes } : {}) }
    }),
  }
}

export function serializeNote(document: JSONContent): string {
  const inline = (node: JSONContent): string =>
    node.type === 'noteAttachment'
      ? attachmentToken(node.attrs!.id)
      : node.type === 'hardBreak'
        ? '\n'
        : (node.text ?? node.content?.map(inline).join('') ?? '')
  return (
    document.content
      ?.map((node) => (node.type === 'noteDivider' ? divider : inline(node)))
      .join('\n') ?? ''
  )
}

export function noteText(content: string, attachments: Attachment[] = []): string {
  const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
  return sectionText(content).replace(
    attachmentPattern,
    (_, id) => byId.get(id)?.filename ?? '[file]',
  )
}

/** Map the plain storage offset to an editor position, including atomic references. */
export function notePosition(document: ProseMirrorNode, target: number): number {
  let offset = 0,
    result: number | undefined
  target = Math.max(0, target)
  document.forEach((paragraph, position, index) => {
    if (result !== undefined) return
    if (index) offset++
    if (paragraph.type.name === 'noteDivider') {
      if (target <= offset + divider.length) result = position
      offset += divider.length
      return
    }
    paragraph.forEach((node, inlinePosition) => {
      if (result !== undefined) return
      const length =
        node.type.name === 'noteAttachment'
          ? attachmentToken(node.attrs.id).length
          : (node.text?.length ?? 1)
      if (target <= offset + length)
        result =
          position +
          1 +
          inlinePosition +
          (node.isText ? Math.max(0, target - offset) : target > offset ? 1 : 0)
      offset += length
    })
    if (target <= offset && result === undefined) result = position + paragraph.nodeSize - 1
  })
  return result ?? Math.max(1, document.content.size - 1)
}
export function noteOffset(document: ProseMirrorNode, position: number): number {
  return document.textBetween(0, position, '\n', noteLeaf).length
}
export function noteLeaf(node: ProseMirrorNode): string {
  if (node.type.name === 'noteDivider') return divider
  return node.type.name === 'noteAttachment' ? attachmentToken(node.attrs.id) : '\n'
}

/** Replace only a still-matching selection if an upload outlives its editor. */
export function insertNoteContent(
  content: string,
  value: { content: string; offset: number; end: number; replaced: string },
): string {
  let start = Math.max(0, Math.min(value.offset, content.length))
  for (const match of content.matchAll(attachmentPattern))
    if (start > match.index && start < match.index + match[0].length) {
      start = match.index + match[0].length
      break
    }
  const end =
    start === value.offset && content.slice(start, value.end) === value.replaced ? value.end : start
  return content.slice(0, start) + value.content + content.slice(end)
}
