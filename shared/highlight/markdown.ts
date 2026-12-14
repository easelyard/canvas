// Fenced code in a parsed document, coloured by the same grammars and themes as the file reader.
// Comark's own Shiki plugin does the transform; Canvas only says which languages a document uses,
// so a fence whose language no grammar names keeps its text exactly as written.
import { highlightCodeBlocks } from 'comark/plugins/shiki/core'
import type { MarkdownDocument } from 'comark'
import { highlightThemes, languageOfFence, loadGrammar } from './index.ts'

export async function highlightMarkdown(tree: MarkdownDocument): Promise<MarkdownDocument> {
  const languages = new Set<string>()
  const walk = (node: unknown) => {
    if (!Array.isArray(node)) return
    const [tag, attributes] = node as [string, Record<string, unknown>, ...unknown[]]
    if (tag === 'pre' && typeof attributes?.language === 'string') {
      const language = languageOfFence(attributes.language)
      if (language) languages.add(language)
    }
    for (const child of node.slice(2)) walk(child)
  }
  tree.nodes.forEach(walk)
  if (!languages.size) return tree
  const themes = await highlightThemes()
  const grammars = (await Promise.all([...languages].map(loadGrammar))).flat()
  return highlightCodeBlocks(tree, { themes, languages: grammars })
}
