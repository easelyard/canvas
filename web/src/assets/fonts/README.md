# Bundled fonts

| Directory  | Upstream release                                                                          | Assets                                                                       |
| ---------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `maple`    | [Maple Mono 7.9](https://github.com/subframe7536/maple-font/releases/tag/v7.9)            | NF CN, regular/bold/italic/bold italic, split into text, icon and CJK slices |
| `cascadia` | [Cascadia Code 2407.24](https://github.com/microsoft/cascadia-code/releases/tag/v2407.24) | PL, variable upright and italic                                              |

Maple uses the four NF CN members of `MapleMono-NF-CN-unhinted.zip`, converted to WOFF2 with
fonttools 4.61.1 and Brotli 1.2.1 without changes to glyphs, names or features, then split into
`-text`, `-icons` and `-cjk` slices by `npm run fonts:split -- <dir>`. The script uses HarfBuzz
(`subset-font`) for the text and icon slices, fontTools for the CJK slice and to verify every
style's character coverage, advance widths and character-variant features. The Normal NF CN
choice uses the same files with the features that select its glyph forms. Cascadia files are
unchanged official WOFF2 members.
