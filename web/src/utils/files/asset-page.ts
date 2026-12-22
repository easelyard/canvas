import type { AssetOrder, ProvenanceKind } from '../../../../shared/assets.ts'

/** What a timeline asks the server for: one page, in one order, of everything or a part. */
export interface AssetPageQuery {
  order: AssetOrder
  size: number
  page: number
  /** Ask for the page that holds this Asset. */
  focus?: string
  /** Only this terminal's Assets. */
  window?: { terminalId: string }
  /** Only Assets that one kind of write created. */
  provenance?: ProvenanceKind
  /** Include Assets read after this server timestamp. */
  unreadSince?: number
}

/** The query as the server reads it; two queries ask the same exactly when these are equal. */
export const assetPageParams = (query: AssetPageQuery) =>
  new URLSearchParams({
    order: query.order,
    size: String(query.size),
    page: String(query.page),
    ...(query.focus ? { focus: query.focus } : {}),
    ...(query.window ? { terminalId: query.window.terminalId } : {}),
    ...(query.provenance ? { provenance: query.provenance } : {}),
    ...(query.unreadSince !== undefined ? { unreadSince: String(query.unreadSince) } : {}),
  })
