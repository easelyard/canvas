// The Markdown page of the site preview: the service worker hands it a Markdown document opened as a
// page, and it renders the document as GitHub does, with inline HTML, in the reader's light or dark
// scheme. Links and images stay relative to the document, so its pages link to each other as they
// do in a repository. Highlighting and math load only for a document that has them. The page runs
// on the site's own origin, with no more rights than the site's HTML pages, so its HTML is the
// author's to keep, as theirs is.
import 'github-markdown-css/github-markdown.css'
import './markdown.css'
import { createMarkdownParser, type ComarkPlugin, type ElementNode, type Node } from 'comark'
import { renderHtmlFromDocument } from 'comark/render/html'
import alert from 'comark/plugins/alert'
import emoji from 'comark/plugins/emoji'
import footnotes from 'comark/plugins/footnotes'
import frontmatter from 'comark/plugins/frontmatter'
import html from 'comark/plugins/html'
import linkify from 'comark/plugins/linkify'
import math from 'comark/plugins/math'
import taskList from 'comark/plugins/task-list'
import { sitePreviewFolder } from '../shared/site-preview'
import { extensions } from '../web/src/utils/files/code-preview-language'
import { grammars } from '../web/src/utils/files/code-preview-grammars'

/** Lucide icons for GitHub's alerts, read from the icon set when the page is built. */
declare const __CANVAS_ALERT_ICONS__: Record<string, string>

const alerts = ['note', 'tip', 'important', 'warning', 'caution']
const alertMarker = new RegExp(`^\\[!(${alerts.join('|')})\\](?=[ \\t]*(?:\\n|$))`, 'iu')

/**
 * GitHub writes an alert's marker and a footnote's reference in brackets, which comark reads as
 * spans only with its component syntax (MDC), which GitHub does not have and which would change
 * other text. This makes spans of just these two, where GitHub reads them, for comark's footnote
 * and alert plugins that follow it.
 */
const githubBrackets: ComarkPlugin = {
  name: 'canvas-github-brackets',
  post(state) {
    const notes = state.footnote as Map<string, string> | undefined
    const references = (text: string): Node[] =>
      text
        .split(/(\[\^[^\s\]]+\])/u)
        .filter(Boolean)
        .map((part) => {
          const label = /^\[\^([^\s\]]+)\]$/u.exec(part)?.[1]
          return label && notes?.has(label) ? ['span', {}, `^${label}`] : part
        })
    const walk = (node: Node) => {
      if (typeof node === 'string' || node[0] === null || ['code', 'pre'].includes(node[0])) return
      const element = node as ElementNode,
        children = element.slice(2) as Node[]
      element.splice(
        2,
        children.length,
        ...children.flatMap((child) =>
          typeof child === 'string' ? references(child) : (walk(child), [child]),
        ),
      )
      if (element[0] !== 'blockquote') return
      // A quote of one paragraph holds its text directly.
      const first = element[2] as Node | undefined,
        quote = Array.isArray(first) && first[0] === 'p' ? (first as ElementNode) : element,
        text = quote[2]
      const marker = typeof text === 'string' && alertMarker.exec(text)
      if (!marker || typeof text !== 'string') return
      const span: ElementNode = ['span', {}, `!${marker[1]}`]
      quote.splice(2, 1, span, text.slice(marker[0].length))
    }
    state.tree.nodes.forEach(walk)
  },
}
const parse = createMarkdownParser({
  registerDefaultPlugins: false,
  autoClose: false,
  headingIds: true,
  plugins: [
    frontmatter(),
    html(),
    taskList(),
    linkify(),
    math(),
    emoji(),
    githubBrackets,
    footnotes({ hr: false }),
    alert(),
  ],
})

const source = JSON.parse(document.getElementById('canvas-markdown')?.textContent || '""')
const article = document.createElement('article')
article.className = 'markdown-body'
article.innerHTML = await renderHtmlFromDocument(await parse(source))
for (const quote of article.querySelectorAll('blockquote[as]')) alertBox(quote)
for (const heading of article.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]'))
  heading.prepend(anchor(heading.id))
// Other sites open beside Canvas; the preview frame keeps to this one.
for (const link of article.querySelectorAll<HTMLAnchorElement>('a[href]'))
  if (link.origin !== location.origin && /^https?:$/u.test(link.protocol)) {
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
document.body.replaceChildren(article)
document.title = article.querySelector('h1')?.textContent?.trim() || document.title
try {
  document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView()
} catch {
  // An address that names no heading stays at the top.
}
await Promise.all([highlight(article), typeset(article)])

function alertBox(quote: Element) {
  const kind = quote.getAttribute('as')!
  if (!alerts.includes(kind)) return quote.removeAttribute('as')
  const box = document.createElement('div')
  box.className = `markdown-alert markdown-alert-${kind}`
  const title = document.createElement('p')
  title.className = 'markdown-alert-title'
  title.innerHTML = __CANVAS_ALERT_ICONS__[kind]!
  title.append(kind[0]!.toUpperCase() + kind.slice(1))
  box.append(title, ...quote.childNodes)
  quote.replaceWith(box)
}

function anchor(id: string) {
  const link = document.createElement('a')
  link.className = 'anchor'
  link.href = `#${encodeURIComponent(id)}`
  link.setAttribute('aria-hidden', 'true')
  link.innerHTML = '<span class="octicon octicon-link"></span>'
  return link
}

/** Fenced code in the grammars Canvas highlights with, coloured for both schemes at once. */
async function highlight(root: Element) {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')]
    .map((code) => {
      const name = /language-(\S+)/u.exec(code.className)![1]!.toLowerCase()
      return { code, language: name in grammars ? name : extensions[name] }
    })
    .filter((block) => block.language && block.language in grammars)
  if (!blocks.length) return
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] =
    await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      import('shiki/themes/github-light.mjs'),
      import('shiki/themes/github-dark.mjs'),
    ])
  const highlighter = await createHighlighterCore({
    themes: [light.default, dark.default],
    langs: await Promise.all(
      [...new Set(blocks.map((block) => block.language!))].map(
        async (language) => (await grammars[language]!()).default,
      ),
    ),
    engine: createJavaScriptRegexEngine(),
  })
  for (const { code, language } of blocks)
    code.parentElement!.outerHTML = highlighter.codeToHtml(code.textContent || '', {
      lang: language!,
      themes: { light: 'github-light', dark: 'github-dark' },
      defaultColor: false,
    })
}

/** Math as KaTeX sets it, keeping an invalid formula's source visible as the app does. */
async function typeset(root: Element) {
  const formulas = [...root.querySelectorAll('math.math')]
  if (!formulas.length) return
  const style = document.createElement('link')
  style.rel = 'stylesheet'
  style.href = `${sitePreviewFolder}katex.css`
  document.head.append(style)
  const { default: katex } = await import('katex')
  for (const formula of formulas) {
    const inline = formula.classList.contains('inline')
    const element = document.createElement(inline ? 'span' : 'div')
    element.className = inline ? 'math inline' : 'math block'
    element.innerHTML = katex.renderToString(formula.getAttribute('content') || '', {
      throwOnError: false,
      displayMode: !inline,
    })
    formula.replaceWith(element)
  }
}
