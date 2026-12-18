import { computed } from 'vue'
import { defineStore } from 'pinia'
import { useLocalStorage, useMediaQuery } from '@vueuse/core'
import { activeInstance } from '../composables/instances/instances.ts'
import {
  overviewFocusStatuses,
  overviewStatuses,
  type OverviewOrder,
  type OverviewScope,
} from '../utils/canvas/overview.ts'
import type { ProgramStatus } from '../../../shared/status.ts'

const local = { listenToStorageChanges: false, writeDefaults: false }
export type PanModifier = 'alt' | 'ctrl-alt' | 'off'
export const allFeatures = ['working-set', 'assets', 'notes', 'automation', 'devices'] as const
export type Feature = (typeof allFeatures)[number]

/** How this browser shows canvases. Filters hide windows; arrangement never does. */
export const useViewStore = defineStore('view', () => {
  const panModifier = useLocalStorage<PanModifier>('canvas:pan-modifier', 'alt')
  const mica = useLocalStorage<'off' | 'subtle' | 'standard'>('canvas:mica', 'subtle')
  const solid = useMediaQuery('(prefers-reduced-transparency: reduce), (forced-colors: active)')
  const micaStrength = computed(() =>
    solid.value || mica.value === 'off' ? 0 : mica.value === 'standard' ? 1 : 0.62,
  )
  const minimap = useLocalStorage('canvas:view:minimap', true, local)
  const navigation = useLocalStorage('canvas:view:navigation', true, local)
  /**
   * The optional features the sidebar offers. What is kept is what this browser switched off, so a
   * Feature added later starts on, as each does.
   */
  const off = useLocalStorage<Feature[]>('canvas:view:features-off', [], local)
  const features = computed({
    get: () => allFeatures.filter((feature) => !off.value.includes(feature)),
    set: (on: Feature[]) => (off.value = allFeatures.filter((feature) => !on.includes(feature))),
  })

  const overviewKey = (name: string) => () => `canvas:overview:${activeInstance.value.id}:${name}`
  // Filters: which windows Overview lists.
  const statuses = useLocalStorage<ProgramStatus[]>(
    overviewKey('statuses'),
    [...overviewStatuses],
    local,
  )
  const scope = useLocalStorage<OverviewScope>(overviewKey('scope'), 'all', local)
  // Arrangement: how the listed windows are laid out.
  const order = useLocalStorage<OverviewOrder>(overviewKey('order'), 'native', local)
  const perRow = useLocalStorage(overviewKey('per-row'), 0, local)

  const statusFiltered = computed(() => statuses.value.length !== overviewStatuses.length)
  const focusPreset = computed(
    () =>
      statuses.value.length === overviewFocusStatuses.length &&
      overviewFocusStatuses.every((status) => statuses.value.includes(status)),
  )
  /** Some windows are hidden. Sorting and wrapping change the layout, not the set. */
  const filtered = computed(() => statusFiltered.value || scope.value !== 'all')
  const arranged = computed(() => order.value !== 'native' || perRow.value !== 0)
  /** Windows without an agent status are listed, so Overview can also offer to create one. */
  const showsCreation = computed(() => statuses.value.includes('unknown'))

  function clearFilters() {
    statuses.value = [...overviewStatuses]
    scope.value = 'all'
  }
  function reset() {
    clearFilters()
    order.value = 'native'
    perRow.value = 0
  }

  return {
    panModifier,
    mica,
    micaStrength,
    minimap,
    navigation,
    features,
    statuses,
    scope,
    order,
    perRow,
    statusFiltered,
    focusPreset,
    filtered,
    arranged,
    showsCreation,
    clearFilters,
    reset,
  }
})
