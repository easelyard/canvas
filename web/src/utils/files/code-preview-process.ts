import { languageOfFile, highlightTokens } from '../../../../shared/highlight/index.ts'
import {
  parsers,
  textCapabilities,
  type CodePreviewRequest,
  type CodePreviewResult,
} from './code-preview-language.ts'
import type { Plugin } from 'prettier'

async function format(text: string, language: string): Promise<string> {
  const { format } = await import('prettier/standalone')
  const plugins: Plugin[] = []
  if (['html', 'vue'].includes(language)) plugins.push(await import('prettier/plugins/html'))
  if (['javascript', 'jsx', 'json', 'jsonc', 'html', 'vue'].includes(language))
    plugins.push(await import('prettier/plugins/babel'))
  if (['typescript', 'tsx', 'vue'].includes(language))
    plugins.push(await import('prettier/plugins/typescript'))
  if (['javascript', 'jsx', 'typescript', 'tsx', 'json', 'jsonc', 'html', 'vue'].includes(language))
    plugins.push(await import('prettier/plugins/estree'))
  if (['css', 'scss', 'less', 'html', 'vue'].includes(language))
    plugins.push(await import('prettier/plugins/postcss'))
  if (language === 'markdown') plugins.push(await import('prettier/plugins/markdown'))
  if (language === 'yaml') plugins.push(await import('prettier/plugins/yaml'))
  return format(text, {
    parser: parsers[language],
    plugins,
    printWidth: 100,
    tabWidth: 2,
    proseWrap: 'preserve',
  })
}

/** Bound the DOM spans: long (often formatted) files keep the rest as plain text. */
export const MAX_HIGHLIGHT_TOKENS = 20_000

/** No source HTML is returned: consumers render token text through ordinary escaping. */
export async function processCode(request: CodePreviewRequest): Promise<CodePreviewResult> {
  const capabilities = textCapabilities(request.filename),
    language = languageOfFile(request.filename)
  const result: CodePreviewResult = { text: request.text }
  if (!language) return result
  if (request.format && capabilities.format) {
    try {
      result.text = await format(request.text, language)
    } catch {
      result.formatError = true
    }
  }
  if (request.highlight && capabilities.highlight) {
    try {
      const tokens = await highlightTokens(result.text, language)
      if (tokens.map((token) => token.text).join('') !== result.text) result.highlightError = true
      else {
        const shown = tokens.slice(0, MAX_HIGHLIGHT_TOKENS),
          rest = tokens
            .slice(MAX_HIGHLIGHT_TOKENS)
            .map((token) => token.text)
            .join('')
        result.tokens = rest ? [...shown, { text: rest }] : shown
      }
    } catch {
      result.highlightError = true
    }
  }
  return result
}
