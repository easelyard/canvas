import { languageOfFile } from '../../../../shared/highlight/index.ts'

export interface CodePreviewRequest {
  text: string
  filename: string
  format: boolean
  highlight: boolean
}
export interface CodePreviewToken {
  text: string
  /** Light colour inline, dark colour in `--shiki-dark`; see `shared/highlight`. */
  style?: string
}
export interface CodePreviewResult {
  text: string
  tokens?: CodePreviewToken[]
  formatError?: true
  highlightError?: true
}

/** Languages Prettier formats, and the parser that does it. Highlighting needs no table of its
 * own: `languageOfFile` reads Shiki's own ids and aliases. */
const parsers: Record<string, string> = {
  javascript: 'babel',
  jsx: 'babel',
  typescript: 'typescript',
  tsx: 'typescript',
  json: 'json',
  jsonc: 'json',
  vue: 'vue',
  html: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  markdown: 'markdown',
  yaml: 'yaml',
}

export function textCapabilities(filename: string) {
  const language = languageOfFile(filename)
  return {
    format: !!language && language in parsers,
    highlight: !!language,
    html: language === 'html',
  }
}
export { parsers }
