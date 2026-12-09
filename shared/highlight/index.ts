// The one place Canvas colours code. Shiki's own bundled language list decides what a fence or a
// file name means, its two GitHub themes colour both schemes in one pass, and a grammar loads the
// first time something asks for it. The file reader (in its worker), the Markdown previews and the
// site preview's Markdown page all read their rules from here, so a language is added once.
import type { HighlighterCore, LanguageRegistration, ThemeRegistration } from 'shiki/core'
import { bundledLanguagesInfo } from 'shiki/langs'

/** A token of highlighted code. `style` carries the light scheme's colour inline and the dark
 * scheme's in `--shiki-dark`, so what renders as light counts as dark by one stylesheet rule. */
export interface HighlightToken {
  text: string
  style?: string
}

export interface HighlightThemes {
  light: ThemeRegistration
  dark: ThemeRegistration
}

const grammars = new Map(bundledLanguagesInfo.map((language) => [language.id, language]))
/** Every id and alias Shiki names a language by, lowercased, so a fence is read as written. */
const names = new Map<string, string>()
for (const language of bundledLanguagesInfo) {
  names.set(language.id, language.id)
  for (const alias of language.aliases ?? []) names.set(alias.toLowerCase(), language.id)
}

/** Files whose language their name states where no extension does. */
const files: Record<string, string> = {
  'cmakelists.txt': 'cmake',
  dockerfile: 'docker',
  gemfile: 'ruby',
  justfile: 'just',
  makefile: 'make',
  rakefile: 'ruby',
  vagrantfile: 'ruby',
}

/** Extensions Shiki names no language by. Every other extension is read as an id or an alias. */
const extensions: Record<string, string> = {
  cjs: 'javascript',
  cts: 'typescript',
  h: 'c',
  hh: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  mjs: 'javascript',
  mts: 'typescript',
  pyw: 'python',
  rbw: 'ruby',
  svg: 'xml',
}

function named(name: string): string | undefined {
  const language = names.get(name)
  return language && grammars.has(language) ? language : undefined
}

/** The language a fence names, as its author writes it: `kt`, `c++`, `bash`. */
export function languageOfFence(name: string): string | undefined {
  return named(name.trim().toLowerCase())
}

/** The language a file's name gives it: one its name states, else its extension. */
export function languageOfFile(filename: string): string | undefined {
  const name = filename.split(/[\\/]/u).at(-1)?.toLowerCase() ?? ''
  const file = files[name]
  if (file) return file
  const dot = name.lastIndexOf('.')
  if (dot < 0) return undefined
  const extension = name.slice(dot + 1)
  return extensions[extension] ?? named(extension)
}

let themes: Promise<HighlightThemes> | undefined
/** GitHub's light and dark grammars, loaded once; they are what the site preview has always used. */
export function highlightThemes(): Promise<HighlightThemes> {
  if (themes) return themes
  const loaded = Promise.all([
    import('shiki/themes/github-light.mjs'),
    import('shiki/themes/github-dark.mjs'),
  ]).then(([light, dark]) => ({ light: light.default, dark: dark.default }))
  themes = loaded
  loaded.catch(() => {
    themes = undefined
  })
  return loaded
}

const loads = new Map<string, Promise<LanguageRegistration[]>>()
/** A grammar, loaded once however many readers ask for it. */
export function loadGrammar(language: string): Promise<LanguageRegistration[]> {
  const info = grammars.get(language)
  if (!info) return Promise.reject(new Error(`No grammar for ${language}`))
  const loaded = loads.get(language)
  if (loaded) return loaded
  const load = info.import().then((module) => module.default)
  loads.set(language, load)
  load.catch(() => loads.delete(language))
  return load
}

let highlighter: Promise<HighlighterCore> | undefined
function core(): Promise<HighlighterCore> {
  if (highlighter) return highlighter
  const created = Promise.all([
    import('shiki/core'),
    import('shiki/engine/javascript'),
    highlightThemes(),
  ]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, { light, dark }]) =>
    createHighlighterCore({
      themes: [light, dark],
      langs: [],
      // Shiki's grammars come from TextMate; a few use regex the JavaScript engine cannot run.
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    }),
  )
  highlighter = created
  created.catch(() => {
    highlighter = undefined
  })
  return created
}

/** Shiki's inline style: colour, weight and decoration, with the dark scheme's colour beside it. */
function inlineStyle(properties: Record<string, string> | undefined): string | undefined {
  const entries = Object.entries(properties ?? {})
  return entries.length ? entries.map(([name, value]) => `${name}:${value}`).join(';') : undefined
}

/** The tokens of one piece of code, for a reader that renders text rather than HTML. The tokens
 * read back as exactly `text`, its own line endings included. */
export async function highlightTokens(text: string, language: string): Promise<HighlightToken[]> {
  const highlighter = await core()
  if (!highlighter.getLoadedLanguages().includes(language))
    await highlighter.loadLanguage(await loadGrammar(language))
  const { tokens } = highlighter.codeToTokens(text.replace(/\r\n|\r/gu, '\n'), {
    lang: language,
    themes: { light: 'github-light', dark: 'github-dark' },
    tokenizeMaxLineLength: 100_000,
  })
  const endings = [...text.matchAll(/\r\n|\r|\n/gu)].map((match) => match[0])
  const result: HighlightToken[] = []
  const append = (content: string, style?: string) => {
    if (!content) return
    const previous = result.at(-1)
    if (previous && previous.style === style) previous.text += content
    else result.push({ text: content, ...(style ? { style } : {}) })
  }
  tokens.forEach((line, index) => {
    for (const token of line) append(token.content, inlineStyle(token.htmlStyle))
    if (endings[index]) append(endings[index]!)
  })
  return result
}
