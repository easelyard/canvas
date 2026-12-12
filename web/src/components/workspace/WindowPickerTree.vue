<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMobileLayout } from '../../composables/mobile-layout'
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTree, { type TreeItem } from '@nuxt/ui/components/Tree.vue'
import type { Connection, Runtime, RuntimeResource } from '../../api/types'
import {
  pickerChecked,
  pickerGroups,
  pickerWindowChoice,
  updatePickerSelection,
  type PickerWindow,
} from '../../utils/workspace/window-picker'
import StatusDot from '../StatusDot.vue'
import { needsAttention } from '../../utils/workspace/canvas-status'
import { useTreeActions } from '../../composables/workspace/tree-actions'
import WindowTitle from './WindowTitle.vue'
import { windowLabel } from '../../utils/workspace/window-title'

type PickerItem = TreeItem & {
  key: string
  eligible: string[]
  /** A runtime group or space row, which takes operations on that group. */
  kind?: 'runtime' | 'space'
  runtimeId?: string
  spaceId?: string
  count?: number
  window?: PickerWindow
  live?: boolean
  /** In single choice, what choosing this row picks: a runtime or a terminal. */
  choice?: string
  children?: PickerItem[]
}
const props = defineProps<{
  resources: RuntimeResource[]
  connections: Connection[]
  runtimes: Runtime[]
  query: string
  /** Many windows, by key; or, with `single`, the one chosen row's value. */
  selected: string[]
  existing?: Set<string>
  fresh?: boolean
  /**
   * One choice instead of many: a Runtime or window row, with `none` as an optional first row.
   * Values are Runtime IDs or `runtimeId/windowId`, the empty string for `none`.
   */
  single?: { none?: string }
}>()
const emit = defineEmits<{ 'update:selected': [value: string[]] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const tree = useTreeActions()
const NONE = '\u0000none'
const online = computed(
  () =>
    new Set(
      props.resources
        .filter((connection) => connection.status === 'online' && !connection.error)
        .map((connection) => connection.id),
    ),
)
const items = computed<PickerItem[]>(() => {
  const groups = pickerGroups(
    props.connections,
    props.runtimes,
    props.resources,
    props.query,
    props.existing ?? new Set(),
  )
  // A single choice also offers runtimes with nothing open.
  const connections = props.single
    ? props.connections
        .filter(
          (connection) =>
            `${connection.name}`
              .toLocaleLowerCase()
              .includes(props.query.trim().toLocaleLowerCase()) ||
            props.runtimes.some(
              (runtime) =>
                runtime.connectionId === connection.id &&
                groups.some((group) => group.runtimeId === runtime.id),
            ),
        )
        .flatMap((connection) =>
          props.runtimes
            .filter((runtime) => runtime.connectionId === connection.id)
            .map(
              (runtime) =>
                groups.find((group) => group.runtimeId === runtime.id) ?? {
                  id: runtime.id,
                  name: `${connection.name} / ${runtime.name}`,
                  runtimeId: runtime.id,
                  spaces: [],
                  eligible: [],
                },
            ),
        )
    : groups
  const rows: PickerItem[] = connections.map((connection) => ({
    key: connection.runtimeId,
    label: connection.name,
    icon: 'i-lucide-server',
    eligible: connection.eligible,
    kind: 'runtime' as const,
    runtimeId: connection.runtimeId,
    choice: props.single ? connection.runtimeId : undefined,
    count: connection.spaces.reduce((count, space) => count + space.windows.length, 0),
    children: connection.spaces.map((space) => ({
      key: `${connection.runtimeId}/${space.id}`,
      label: space.name,
      icon: 'i-lucide-layers',
      eligible: space.eligible,
      kind: 'space' as const,
      runtimeId: connection.runtimeId,
      spaceId: space.id,
      count: space.windows.length,
      children: space.windows.map((window) => ({
        key: window.key,
        label: windowLabel(window),
        slot: 'window' as const,
        disabled: !props.single && window.added,
        eligible: window.added && !props.single ? [] : [window.key],
        choice: props.single ? pickerWindowChoice(connection.runtimeId, window.id) : undefined,
        runtimeId: connection.runtimeId,
        spaceId: space.id,
        window,
        live: !!props.fresh && online.value.has(connection.runtimeId),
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
  items.value.flatMap((connection) => [
    connection.key,
    ...(connection.children ?? []).map((space) => space.key),
  ]),
)
const collapsed = ref(new Set<string>())
// One choice opens on its own row: every other connection starts folded.
watch(
  () => !!props.single,
  (single) => {
    if (!single) return
    const chosen = props.selected[0]?.split('/')[0]
    collapsed.value = new Set(
      items.value.filter((item) => item.key !== chosen).map((item) => item.key),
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
// Slot items arrive as the stock TreeItem type.
const picked = (item: unknown) => item as PickerItem
const chosen = (item: PickerItem) => item.choice !== undefined && props.selected[0] === item.choice
function toggle(item: PickerItem, checked = pickerChecked(item.eligible, selected.value) !== true) {
  if (props.single) {
    if (item.choice !== undefined) emit('update:selected', [item.choice])
    return
  }
  if (item.eligible.length)
    emit('update:selected', updatePickerSelection(props.selected, item.eligible, checked))
}
// The checkboxes own selection: a row click opens a group or checks a window, the keyboard checks
// either. A single choice is the row itself: clicking a connection or a terminal chooses it.
function select(event: CustomEvent<{ originalEvent: Event }>, item: TreeItem) {
  event.preventDefault()
  const row = picked(item)
  if (
    props.single
      ? row.choice !== undefined
      : row.window || event.detail.originalEvent.type !== 'click'
  )
    toggle(row)
}
</script>

<template>
  <UTree
    v-model:expanded="expanded"
    :items="items"
    :as="{ link: 'div' }"
    :get-key="(item) => picked(item).key"
    color="neutral"
    :size="touch ? 'lg' : 'sm'"
    class="window-picker-tree max-h-[min(420px,calc(var(--mobile-height,var(--ui-viewport-height))/2))] overflow-auto overscroll-contain rounded-md p-1 ring ring-default"
    :ui="{
      link: touch ? 'min-h-[44px]' : undefined,
      linkLabel: 'flex min-w-0 items-center gap-1.5',
    }"
    :role="single ? 'radiogroup' : undefined"
    @select="select"
  >
    <template #item-leading="{ item, ui }">
      <span v-if="single" class="flex">
        <span
          v-if="picked(item).choice !== undefined"
          class="picker-radio"
          role="radio"
          :aria-checked="chosen(picked(item))"
          :aria-label="item.label"
        />
        <span v-else class="picker-radio-space" />
      </span>
      <span v-else class="flex" @click.stop @keydown.stop>
        <UCheckbox
          :model-value="pickerChecked(picked(item).eligible, selected)"
          :disabled="!picked(item).eligible.length"
          :aria-label="t('windowPicker.selectGroup', { name: item.label })"
          tabindex="-1"
          @update:model-value="toggle(picked(item), $event === true)"
        />
      </span>
      <UIcon :name="item.icon!" :class="ui.linkLeadingIcon()" class="text-dimmed" />
    </template>
    <template #item-label="{ item }">
      <span class="truncate" :title="item.label">{{ item.label }}</span>
      <span v-if="picked(item).count !== undefined" class="flex-none text-dimmed tabular-nums">
        {{ n(picked(item).count || 0) }}
      </span>
    </template>
    <template #window-leading="{ item }">
      <span
        v-if="single"
        class="picker-radio"
        role="radio"
        :aria-checked="chosen(picked(item))"
        :aria-label="picked(item).label"
      />
      <UCheckbox
        v-else
        :model-value="pickerChecked(picked(item).eligible, selected) === true"
        :disabled="picked(item).disabled"
        :aria-label="picked(item).label"
        tabindex="-1"
        class="pointer-events-none"
      />
      <StatusDot
        :status="picked(item).window!.status"
        :pulse="picked(item).live && needsAttention(picked(item).window!.status)"
        decorative
      />
    </template>
    <template #window-label="{ item }">
      <WindowTitle class="truncate" :window="picked(item).window!" />
    </template>
    <!-- The operations of the connection's own tree, on its rows: a space from a connection, a
         tab, a rename or a close from a space, and a terminal renamed or closed. -->
    <template #item-trailing="{ item }">
      <span
        class="flex flex-none items-center gap-0.5"
        :class="
          touch
            ? ''
            : 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
        "
        @click.stop
      >
        <UButton
          v-if="picked(item).kind === 'runtime'"
          icon="i-lucide-plus"
          color="neutral"
          variant="ghost"
          size="xs"
          :title="t('app.newSpace')"
          :aria-label="t('app.newSpace')"
          @click.stop="tree.newSpace(picked(item).runtimeId!)"
        />
        <template v-else-if="picked(item).kind === 'space'">
          <UButton
            icon="i-lucide-square-plus"
            color="neutral"
            variant="ghost"
            size="xs"
            :title="t('app.newWindow')"
            :aria-label="t('app.newWindow')"
            @click.stop="tree.newTab(picked(item).runtimeId!, picked(item).spaceId!)"
          />
          <UButton
            icon="i-lucide-pencil"
            color="neutral"
            variant="ghost"
            size="xs"
            :title="t('app.renameSpace')"
            :aria-label="t('app.renameSpace')"
            @click.stop="tree.renameSpace(picked(item).runtimeId!, picked(item).spaceId!)"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            :title="t('app.closeSpace')"
            :aria-label="t('app.closeSpace')"
            @click.stop="tree.closeSpace(picked(item).runtimeId!, picked(item).spaceId!)"
          />
        </template>
      </span>
    </template>
    <template #window-trailing="{ item }">
      <span
        class="flex flex-none items-center gap-0.5"
        :class="
          touch
            ? ''
            : 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
        "
        @click.stop
      >
        <UButton
          icon="i-lucide-pencil"
          color="neutral"
          variant="ghost"
          size="xs"
          :title="t('app.renameWindow')"
          :aria-label="t('app.renameWindow')"
          @click.stop="
            tree.renameWindow({
              runtimeId: picked(item).runtimeId!,
              spaceId: picked(item).spaceId!,
              windowId: picked(item).window!.id,
            })
          "
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          :title="t('app.closeWindow')"
          :aria-label="t('app.closeWindow')"
          @click.stop="
            tree.closeWindow({
              runtimeId: picked(item).runtimeId!,
              spaceId: picked(item).spaceId!,
              windowId: picked(item).window!.id,
            })
          "
        />
      </span>
      <UBadge v-if="picked(item).disabled" color="neutral" variant="subtle" size="sm">
        {{ t('windowPicker.added') }}
      </UBadge>
    </template>
  </UTree>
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
/* A row that is not a choice keeps the radio's place, so icons line up across a level. */
.picker-radio-space {
  flex: none;
  width: 1rem;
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
