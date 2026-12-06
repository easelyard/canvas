/** Whether a name is a Markdown document, by its extension, as Canvas reads one. */
export const isMarkdownFile = (name: string) => /\.(?:md|markdown|mdown|mkdn?|mdx)$/iu.test(name)
