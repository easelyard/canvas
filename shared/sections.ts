/** Unlike a literal Markdown rule, an explicit boundary limits what Composer can paste. */
export const divider = '\uFFFC---\uFFFC'
export const sectionText = (content: string) => content.replaceAll(divider, '---')

export const sectionBreaks = (content: string) => [...content.matchAll(/^\uFFFC---\uFFFC$/gmu)]

export function sectionByIndex(content: string, index: number) {
  const separators = sectionBreaks(content)
  const start = index
    ? Math.min(content.length, separators[index - 1]!.index + divider.length + 1)
    : 0
  const end = Math.max(
    start,
    index < separators.length ? separators[index]!.index - 1 : content.length,
  )
  return { start, end, index, count: separators.length + 1, text: content.slice(start, end) }
}

export function sectionAt(content: string, offset: number) {
  let index = 0
  for (const separator of sectionBreaks(content)) {
    if (separator.index >= offset) break
    index++
  }
  return sectionByIndex(content, index)
}

/** Remove the sent section and one adjacent divider, preserving every other line. */
export function withoutSection(content: string, section: ReturnType<typeof sectionAt>) {
  const { start, end, index, count } = section
  const width = divider.length + 2
  return index + 1 < count
    ? content.slice(0, start) + content.slice(end + width)
    : content.slice(0, Math.max(0, start - width))
}

/** Feed one line at a time. Fenced examples stay literal in checklists and paste previews. */
export function markdownLines() {
  let fence = ''
  return (line: string) => {
    const token = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1]
    if (!token) return !fence
    if (!fence) fence = token
    else if (token.startsWith(fence) && line.trim() === token) fence = ''
    return false
  }
}

/** Only real Markdown rules outside code are offered as potential section breaks. */
export function splitRules(text: string, plain = markdownLines()) {
  return text
    .split('\n')
    .map((line) => (plain(line) && line === '---' ? divider : line))
    .join('\n')
}
