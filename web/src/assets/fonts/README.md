# Bundled fonts

| Directory  | Upstream release                                                                          | Assets                                 |
| ---------- | ----------------------------------------------------------------------------------------- | -------------------------------------- |
| `maple`    | [Maple Mono 7.9](https://github.com/subframe7536/maple-font/releases/tag/v7.9)            | NF CN, regular/bold/italic/bold italic |
| `cascadia` | [Cascadia Code 2407.24](https://github.com/microsoft/cascadia-code/releases/tag/v2407.24) | PL, variable upright and italic        |

Maple uses the four NF CN members of `MapleMono-NF-CN-unhinted.zip`, converted to WOFF2 with
fonttools 4.61.1 and Brotli 1.2.1 without changes to glyphs, names or features. The Normal NF CN
choice uses the same files with the OpenType features that select its glyph forms. Cascadia files
are unchanged official WOFF2 members.
