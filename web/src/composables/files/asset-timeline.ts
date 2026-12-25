import { computed, shallowRef, watch } from 'vue'
import type { AssetAssociation, AssetView } from '../../../../shared/assets.ts'
import type { AssetPageQuery } from '../../utils/files/asset-page.ts'
import { iconRoot, listRows } from '../../utils/files/asset-tree.ts'
import { useAssetFolders } from './asset-folders.ts'
import {
  readAsset,
  useAssetDisplay,
  useAssetOrder,
  useAssetPage,
  useAssetPageSize,
} from './assets.ts'

/** A part of the timeline. Its unread cutoff stays as chosen, so reading never shifts pages. */
export type AssetFilter = Pick<AssetPageQuery, 'provenance' | 'unreadSince'>

/** What the timeline shows. Each step replaces it whole, so what a step does not name is over. */
interface Shown {
  page: number
  filter?: AssetFilter | undefined
  /** The Asset whose page is asked for. */
  seeking?: string | undefined
  /** The Asset a visit found, until the person moves on. */
  highlighted?: string | undefined
}

/**
 * The timeline of every Asset, or of one terminal's, a page at a time. A new `focus` visits its
 * Asset: whatever the filter, the timeline turns to the page that holds it and opens its row.
 */
export function useAssetTimeline(options: {
  window: () => Required<AssetAssociation> | undefined
  focus: () => { assetId: string } | undefined
  scroller: () => HTMLElement | null | undefined
}) {
  const order = useAssetOrder()
  const size = useAssetPageSize()
  const display = useAssetDisplay()
  const folders = useAssetFolders()
  const shown = shallowRef<Shown>({ page: 1, seeking: options.focus()?.assetId })

  function show(page: number, filter: AssetFilter | undefined) {
    if (page !== shown.value.page) options.scroller()?.scrollTo({ top: 0 })
    shown.value = { page, filter }
  }
  const turn = (page: number) => show(page, shown.value.filter)
  const choose = (filter?: AssetFilter) => show(1, filter)
  /** The person moved on from the Asset visited. */
  const leave = () => turn(shown.value.page)

  watch([order, size], () => turn(1))
  const { result, pending, failure, refresh } = useAssetPage(() => {
    const { page, filter, seeking } = shown.value
    const window = options.window()
    return {
      order: order.value,
      size: size.value,
      page,
      ...(seeking ? { focus: seeking } : {}),
      ...(window ? { window } : {}),
      ...filter,
    }
  })
  const list = computed(() => result.value?.items ?? [])
  const find = (id?: string) => list.value.find((asset) => asset.id === id)

  // The rows that fold, as the view in use draws them.
  const roots = computed(() =>
    list.value.flatMap(({ id, files, name }) => {
      const row = display.value === 'icons' ? iconRoot(files, name) : listRows(files, name)[0]!
      return row.children ? [{ asset: id, root: row.key }] : []
    }),
  )
  watch(
    roots,
    (rows) => rows.forEach(({ asset, root }) => folders.arrive(asset, root, rows.length === 1)),
    { immediate: true },
  )

  /** Only a visit opens and reads an Asset: live updates leave the person's place alone. */
  function reveal(asset: AssetView) {
    const { page, filter } = shown.value
    shown.value = { page, filter, highlighted: asset.id }
    options
      .scroller()
      ?.querySelector(`[data-asset="${CSS.escape(asset.id)}"]`)
      ?.scrollIntoView({ block: 'center' })
    const row = roots.value.find((item) => item.asset === asset.id)
    if (row) folders.setOpen(asset.id, [[row.root, true]])
    readAsset(asset)
  }
  // Both run once the rows are drawn, for a visit to scroll to its own.
  watch(
    options.focus,
    (focus) => {
      if (!focus) return leave()
      const { page, filter, seeking } = shown.value
      const asset = find(focus.assetId)
      if (asset && !filter && !pending.value) return reveal(asset)
      shown.value = { page, seeking: focus.assetId }
      if (seeking === focus.assetId && failure.value) refresh()
    },
    { flush: 'post' },
  )
  watch(
    result,
    (answer) => {
      if (!answer) return
      const { page, seeking, highlighted } = shown.value
      const sought = find(seeking)
      // The server picks the page of a visit, and the last one of a timeline that got shorter.
      if (seeking || answer.page !== page || !find(highlighted)) turn(answer.page)
      if (sought) reveal(sought)
    },
    { flush: 'post' },
  )

  return {
    order,
    size,
    display,
    result,
    list,
    roots,
    pending,
    failure,
    refresh,
    page: computed(() => shown.value.page),
    filter: computed(() => shown.value.filter),
    highlighted: computed(() => shown.value.highlighted),
    turn,
    choose,
    leave,
  }
}
