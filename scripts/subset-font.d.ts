declare module 'subset-font' {
  interface SubsetFontOptions {
    targetFormat?: 'sfnt' | 'truetype' | 'woff' | 'woff2'
    keepFeatures?: string[]
  }
  export default function subsetFont(
    buffer: Uint8Array,
    text: string,
    options?: SubsetFontOptions,
  ): Promise<Buffer>
}
