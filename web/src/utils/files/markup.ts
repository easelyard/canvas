import { isMarkdownFile } from '../notes/markdown-file.ts'

export const isHtmlFile = (name: string) => /\.html?$/iu.test(name)
/** Whether a text file is also a document: it shows rendered, or as its source. */
export const isMarkup = (name: string) => isMarkdownFile(name) || isHtmlFile(name)
