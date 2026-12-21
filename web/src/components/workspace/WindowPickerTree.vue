<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMobileLayout } from '../../composables/mobile-layout'
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import UTree from '@nuxt/ui/components/Tree.vue'
import { useWorkspaceStore } from '../../stores/workspace'
import {
  pickerChecked,
  pickerGroups,
  updatePickerSelection,
  type PickerWindow,
} from '../../utils/workspace/window-picker'
import StatusDot from '../StatusDot.vue'
import { needsAttention } from '../../utils/workspace/canvas-status'
import { useTreeActions } from '../../composables/workspace/tree-actions'
import WindowTitle from './WindowTitle.vue'
import { windowLabel } from '../../utils/workspace/window-title'

interface PickerItem {
  key: string
  label: string
  icon?: string
  disabled?: boolean
  eligible: string[]
  /** A runtime group or space row, which takes operations on that group. */
  kind?: 'runtime' | 'space'
  runtimeId?: string
  nativeSpaceId?: string
  count?: number
  window?: PickerWindow
  live?: boolean
  /** In single choice, what choosing this row picks: a runtime or a terminal. */
  choice?: string
  children?: PickerItem[]
}
const props = defineProps<{
  query: string
  /** Many windows, by key; or, with `single`, the one chosen row's value. */
  selected: string[]
  existing?: Set<string>
  /**
   * One choice instead of many: a Runtime or window row, with `none` as an optional first row.
   * Values are runtime or terminal IDs, the empty string for `none`.
   */
  single?: { none?: string }
}>()
const emit = defineEmits<{ 'update:selected': [value: string[]] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const workspace = useWorkspaceStore()
const tree = useTreeActions()
const NONE = '\u0000none'
const online = computed(
  () =>
    new Set(
      workspace.topology
        .filter((listing) => listing.status === 'online' && !listing.error)
        .map((listing) => listing.id),
    ),
)
const items = computed<PickerItem[]>(() => {
  const groups = pickerGroups(
    workspace.connections,
    workspace.runtimes,
    workspace.topology,
    props.query,
    props.existing ?? new Set(),
    !!props.single,
  )
  const rows: PickerItem[] = groups.map((group) => ({
    key: group.runtimeId,
    label: group.name,
    icon: 'i-lucide-server',
    eligible: group.eligible,
    kind: 'runtime' as const,
    runtimeId: group.runtimeId,
    choice: props.single ? group.runtimeId : undefined,
    count: group.spaces.reduce((count, space) => count + space.terminals.length, 0),
    children: group.spaces.map((space) => ({
      key: `${group.runtimeId}/${space.id}`,
      label: space.name,
      icon: 'i-lucide-layers',
      eligible: space.eligible,
      kind: 'space' as const,
      runtimeId: group.runtimeId,
      nativeSpaceId: space.id,
      count: space.terminals.length,
      children: space.terminals.map((window) => ({
        key: window.id,
        label: windowLabel(window),
        disabled: !props.single && window.added,
        eligible: window.added && !props.single ? [] : [window.id],
        choice: props.single ? window.id : undefined,
        window,
        live: workspace.freshStatuses && online.value.has(group.runtimeId),
      })),
    })),
  }))
  return props.single?.none !== undefined && !props.query.trim()
    ? [
        {
          key: NONE,
          label: props.single.none,
          icon: 'i-lucide-circle-off',
          eligible: [],
          choice: '',
        },
        ...rows,
      ]
    : rows
})
const selected = computed(() => new Set(props.selected))
const groups = computed(() =>
  items.value.flatMap((runtime) => [
    runtime.key,
    ...(runtime.children ?? []).map((space) => space.key),
  ]),
)
const collapsed = ref(new Set<string>())
// One choice opens on its own row: every other runtime starts folded.
watch(
  () => !!props.single,
  (single) => {
    if (!single) return
    const chosen = props.selected[0]
    collapsed.value = new Set(
      items.value
        .filter((item) => item.key !== chosen && !(chosen && item.eligible.includes(chosen)))
        .map((item) => item.key),
    )
  },
  { immediate: true },
)
// A search shows every match; otherwise groups stay as the user left them.
const expanded = computed({
  get: () =>
    props.query.trim() ? groups.value : groups.value.filter((key) => !collapsed.value.has(key)),
  set: (keys) => {
    if (!props.query.trim())
      collapsed.value = new Set(groups.value.filter((key) => !keys.includes(key)))
  },
})
function toggle(item: PickerItem, checked = pickerChecked(item.eligible, selected.value) !== true) {
  if (props.single) {
    if (item.choice !== undefined) emit('update:selected', [item.choice])
    return
  }
  if (item.eligible.length)
    emit('update:selected', updatePickerSelection(props.selected, item.eligible, checked))
}
// The checkboxes own selection: a row click opens a group or checks a window, the keyboard checks
// either. A single choice is the row itself: clicking a runtime or a terminal chooses it.
function select(event: CustomEvent<{ originalEvent: Event }>, row: PickerItem) {
  event.preventDefault()
  if (
    props.single
      ? row.choice !== undefined
      : row.window || event.detail.originalEvent.type !== 'click'
  )
    toggle(row)
}
</script>

<template>
  <UTheme :props="{ button: { color: 'neutral', variant: 'ghost', size: 'xs' } }">
    <UTree
      v-model:expanded="expanded"
      :items="items"
      :as="{ link: 'div' }"
      :get-key="(item) => item.key"
      color="neutral"
      size="sm"
      class="window-picker-tree max-h-[min(420px,calc(var(--mobile-height,var(--ui-viewport-height))/2))] overflow-auto overscroll-contain rounded-md p-1 ring ring-default"
      :ui="{
        link: touch ? 'min-h-[44px]' : undefined,
        linkLabel: 'flex min-w-0 items-center gap-1.5',
      }"
      :role="single ? 'radiogroup' : undefined"
      @select="select"
    >
      <template #item-leading="{ item, ui }">
        <template v-if="single">
          <span
            v-if="item.choice !== undefined"
            class="picker-radio"
            role="radio"
            :aria-checked="props.selected[0] === item.choice"
            :aria-label="item.label"
          />
          <span v-else class="w-4 flex-none" />
        </template>
        <UCheckbox
          v-else-if="item.window"
          :model-value="selected.has(item.key) && !item.disabled"
          :disabled="item.disabled"
          :aria-label="item.label"
          tabindex="-1"
          class="pointer-events-none"
        />
        <span v-else class="flex" @click.stop @keydown.stop>
          <UCheckbox
            :model-value="pickerChecked(item.eligible, selected)"
            :disabled="!item.eligible.length"
            :aria-label="t('windowPicker.selectGroup', { name: item.label })"
            tabindex="-1"
            @update:model-value="toggle(item, $event === true)"
          />
        </span>
        <StatusDot
          v-if="item.window"
          :status="item.window.status"
          :pulse="item.live && needsAttention(item.window.status)"
          decorative
        />
        <UIcon
          v-else-if="item.icon"
          :name="item.icon"
          :class="ui.linkLeadingIcon()"
          class="text-dimmed"
        />
      </template>
      <template #item-label="{ item }">
        <WindowTitle v-if="item.window" class="truncate" :window="item.window" />
        <span v-else class="truncate" :title="item.label">{{ item.label }}</span>
        <span v-if="item.count !== undefined" class="flex-none text-dimmed tabular-nums">
          {{ n(item.count) }}
        </span>
      </template>
      <template #item-trailing="{ item }">
        <span
          v-if="item.kind || item.window"
          class="flex flex-none items-center gap-0.5"
          :class="
            !touch &&
            'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
          "
          @click.stop
        >
          <UButton
            v-if="item.kind === 'runtime'"
            icon="i-lucide-plus"
            :title="t('app.newSpace')"
            :aria-label="t('app.newSpace')"
            @click="tree.newSpace(item.runtimeId!)"
          />
          <template v-else-if="item.kind === 'space'">
            <UButton
              icon="i-lucide-square-plus"
              :title="t('app.newWindow')"
              :aria-label="t('app.newWindow')"
              @click="tree.newWindow(item.runtimeId!, item.nativeSpaceId!)"
            />
            <UButton
              icon="i-lucide-pencil"
              :title="t('app.renameSpace')"
              :aria-label="t('app.renameSpace')"
              @click="tree.renameSpace(item.runtimeId!, item.nativeSpaceId!)"
            />
            <UButton
              icon="i-lucide-x"
              :title="t('app.closeSpace')"
              :aria-label="t('app.closeSpace')"
              @click="tree.closeSpace(item.runtimeId!, item.nativeSpaceId!)"
            />
          </template>
          <template v-else-if="item.window">
            <UButton
              icon="i-lucide-pencil"
              :title="t('app.renameWindow')"
              :aria-label="t('app.renameWindow')"
              @click="tree.renameWindow({ terminalId: item.key })"
            />
            <UButton
              icon="i-lucide-x"
              :title="t('app.closeWindow')"
              :aria-label="t('app.closeWindow')"
              @click="tree.closeWindow({ terminalId: item.key })"
            />
          </template>
        </span>
        <UBadge v-if="item.disabled" color="neutral" variant="subtle" size="sm">
          {{ t('windowPicker.added') }}
        </UBadge>
      </template>
    </UTree>
  </UTheme>
</template>

<style scoped>
/* The radio of a single choice: the checkbox's box, round, with Nuxt UI's radio dot. */
.picker-radio {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1rem;
  height: 1rem;
  border-radius: 999px;
  box-shadow: inset 0 0 0 1px var(--ui-border-accented);
  pointer-events: none;
}
.picker-radio[aria-checked='true'] {
  background: var(--ui-primary);
  box-shadow: none;
}
.picker-radio[aria-checked='true']::after {
  content: '';
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  background: var(--ui-bg);
}
</style>
