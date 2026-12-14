import assert from 'node:assert/strict'
import { test } from 'node:test'
import { highlightTokens, languageOfFile, languageOfFence } from './index.ts'
import { highlightMarkdown } from './markdown.ts'

test('a file’s language comes from its name or its extension, never from a guess', () => {
  for (const [filename, language] of [
    ['Main.kt', 'kotlin'],
    ['script.KTS', 'kotlin'],
    ['/a/b/App.java', 'java'],
    ['main.cpp', 'cpp'],
    ['lib.rb', 'ruby'],
    ['Cargo.toml', 'toml'],
    ['config.yml', 'yaml'],
    ['page.html', 'html'],
    ['component.vue', 'vue'],
    ['app.mjs', 'javascript'],
    ['main.h', 'c'],
    ['Dockerfile', 'docker'],
    ['Makefile', 'make'],
  ] as const)
    assert.equal(languageOfFile(filename), language, filename)
  for (const filename of ['README', 'notes.txt', 'archive.html.gz', 'picture.png'])
    assert.equal(languageOfFile(filename), undefined, filename)
})

test('a fence is read as its author writes it, through Shiki’s own ids and aliases', () => {
  for (const [name, language] of [
    ['kt', 'kotlin'],
    ['Kotlin', 'kotlin'],
    ['c++', 'cpp'],
    ['sh', 'shellscript'],
    ['bash', 'shellscript'],
    ['C#', 'csharp'],
    ['yml', 'yaml'],
    ['md', 'markdown'],
  ] as const)
    assert.equal(languageOfFence(name), language, name)
  for (const name of ['', 'nope', 'not a language'])
    assert.equal(languageOfFence(name), undefined, name)
})

test('tokens read back as the exact text and carry both schemes', async () => {
  const text = 'fun main() {\r\n  val greeting = "hello" // note\n}\r'
  const tokens = await highlightTokens(text, 'kotlin')
  assert.equal(tokens.map((token) => token.text).join(''), text)
  const styles = new Set(tokens.flatMap((token) => (token.style ? [token.style] : [])))
  assert(styles.size > 1)
  for (const style of styles) assert.match(style, /color:/u)
  assert([...styles].some((style) => style.includes('--shiki-dark:')))
})

test('a parsed document colours its known fences and leaves the rest as written', async () => {
  const tree = {
    frontmatter: {},
    meta: {},
    nodes: [
      ['pre', { language: 'kt' }, ['code', { class: 'language-kt' }, 'fun main() {}']],
      ['pre', { language: 'nope' }, ['code', { class: 'language-nope' }, 'plain text']],
    ],
  }
  const highlighted = await highlightMarkdown(tree as never)
  const [known, unknown] = highlighted.nodes as [
    ['pre', Record<string, string>, ['code', Record<string, string>, ...unknown[]]],
    ['pre', Record<string, string>, ['code', Record<string, string>, ...unknown[]]],
  ]
  assert.match(known![1].class!, /shiki/u)
  const styles = (node: unknown, found: string[] = []): string[] => {
    if (!Array.isArray(node)) return found
    const [, attributes] = node as [string, Record<string, string>]
    if (attributes?.style) found.push(attributes.style)
    for (const child of node.slice(2)) styles(child, found)
    return found
  }
  assert(
    styles(known).some((style) => style.includes('--shiki-dark:')),
    'a token keeps its dark colour',
  )
  assert.equal(unknown![2][2], 'plain text')
  assert(!styles(unknown).some((style) => style.includes('--shiki-dark:')))
})
