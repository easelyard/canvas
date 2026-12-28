import {
  createMarkdownParser,
  type ComarkPlugin,
  type ElementNode,
  type CommentNode,
  type MarkdownExitPlugin,
} from 'comark'
import { highlightMarkdown } from '../../../../shared/highlight/markdown.ts'
import math from '@comark/plugin-katex'
import security from 'comark/plugins/security'
import { visit } from 'comark/utils'

export interface MarkdownResources {
  document: string
  root: string
}
/** Pandoc tex_math_dollars: `$` opens before a non-space and closes after one, never before a digit. */
const dollarMath = /^\$(?![\s$])((?:\\.|[^\\$\n])*(?:\\.|[^\s\\$]))\$(?!\d)/u
const pandocInlineMath: MarkdownExitPlugin = (md) =>
  md.inline.ruler.at('math_inline', (state, silent) => {
    const match = dollarMath.exec(state.src.slice(state.pos, state.posMax))
    if (!match) return false
    if (!silent)
      Object.assign(state.push('math_inline', 'math', 0), { content: match[1], markup: '$' })
    state.pos += match[0].length
    return true
  })

type LinkElement = ElementNode | CommentNode

function linkUrl(
  resources: MarkdownResources | undefined,
  node: LinkElement,
  value: string,
): URL | undefined {
  try {
    if (!resources) return new URL(value)
    const root = new URL(resources.root),
      base = new URL(resources.document)
    const url =
      value.startsWith('/') && !value.startsWith('//')
        ? new URL(value.slice(1), root)
        : new URL(value, base)
    const local = url.origin === root.origin && url.pathname.startsWith(root.pathname)
    if ((url.origin === root.origin && !local) || (node[0] === 'img' && !local)) return undefined
    return url
  } catch {
    /* Uploaded files have no source directory. */
    return undefined
  }
}

function rewriteLink(resources: MarkdownResources | undefined, node: LinkElement) {
  const key = node[0] === 'a' ? 'href' : 'src'
  const value = String(node[1][key] || '')
  if (resources && node[0] === 'a' && value.startsWith('#')) {
    node[1].target = '_self'
    return
  }
  const url = linkUrl(resources, node, value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    if (node[0] === 'img') return String(node[1].alt || '')
    delete node[1].href
    return
  }
  node[1][key] = url.href
  node[1].referrerpolicy = 'no-referrer'
  if (node[0] === 'a') {
    node[1].target = resources && url.origin === new URL(resources.root).origin ? '_self' : '_blank'
    node[1].rel = 'noopener noreferrer'
  } else node[1].zoom = false
}

function links(resources?: MarkdownResources): ComarkPlugin {
  return {
    name: 'canvas-file-links',
    post({ tree }) {
      visit(
        tree,
        (node) => Array.isArray(node) && (node[0] === 'a' || node[0] === 'img'),
        (node) => {
          if (!Array.isArray(node)) return
          return rewriteLink(resources, node)
        },
      )
    },
  }
}

/** Plain Markdown and KaTeX math only: no HTML, MDC components, attributes, bindings or frontmatter. */
function parser(resources?: MarkdownResources) {
  return createMarkdownParser({
    registerDefaultPlugins: false,
    autoClose: false,
    headingIds: !!resources,
    plugins: [
      math(),
      { name: 'pandoc-inline-math', markdownItPlugins: [pandocInlineMath] },
      security({
        allowedTags: [
          'p',
          'a',
          'blockquote',
          'code',
          'pre',
          'em',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'hr',
          'img',
          'ul',
          'ol',
          'li',
          'strong',
          'table',
          'thead',
          'tbody',
          'td',
          'th',
          'tr',
          'del',
          'br',
          'math',
        ],
        allowedProtocols: ['http', 'https'],
        allowDataImages: false,
      }),
      links(resources),
    ],
  })
}
const uploadedFileParser = parser()
export async function parseFileMarkdown(text: string, resources?: MarkdownResources) {
  const tree = await (resources ? parser(resources)(text) : uploadedFileParser(text))
  // The same grammars and themes the file reader colours code with, applied to the parsed tree.
  return highlightMarkdown(tree)
}
