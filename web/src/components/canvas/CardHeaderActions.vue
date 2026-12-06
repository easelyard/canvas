<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import { computed, ref } from 'vue'
import type { HeaderOrder } from '../../utils/header-capacity'
import { useHeaderCapacity } from '../../composables/header-capacity'
import { useI18n } from 'vue-i18n'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import ToolTransition from '../ToolTransition.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'

/**
 * What a shortcut marks: something the reader has not seen, something live now (a recording), or
 * something on that only watches (a dashcam).
 */
export type HeaderAttention = 'unseen' | 'live' | 'on'

// A card's actions: its shortcuts, Add, the menu with everything else, maximize or restore, and,
// on a card that is not maximized, remove. A maximized card is all of the screen, where a cross
// reads as closing the view: there it is the menu's Remove. On a touch header (mobile) shortcuts
// show by the one capacity rule (useHeaderCapacity); a shortcut that marks something (attention)
// marks its menu and its menu item while it is there: something unseen with the card's dot at the
// top, something going on, such as a recording, with a red dot at the bottom, which breathes while
// it is live.
const props = defineProps<{
  items: DropdownMenuItem[]
  expanded: boolean
  removable?: boolean
  mobile?: boolean
  shortcuts?: string[]
  /** The order shortcuts take a touch header's places in; an array is a group. */
  priority?: HeaderOrder
  /** Shortcuts drawn after Add, nearest the menu. */
  trailing?: string[]
  /** Shortcuts that mark something: unseen (a draft, new Assets) or live (a recording). */
  attention?: Partial<Record<string, HeaderAttention>>
  addLabel: string
  /** The icon a card's own Add shows; a card with a membership menu brings its own trigger. */
  addIcon?: string
  removeLabel?: string
  maximizeLabel?: string
  restoreLabel?: string
  moreLabel?: string
  disabled?: boolean
}>()
const emit = defineEmits<{ add: []; toggle: []; remove: [] }>()
const { t } = useI18n()
const root = ref<HTMLElement>()
/** The order the shortcuts fold in: Add is one of them, wherever a card puts it. */
const order = computed<HeaderOrder>(() => {
  const priority = [...(props.priority ?? props.shortcuts ?? [])]
  return priority.includes('add') ? priority : [...priority, 'add']
})
const visible = useHeaderCapacity(root, {
  touch: () => !!props.mobile,
  shortcuts: () => [...(props.shortcuts ?? []), 'add'],
  order: () => order.value,
})
/** A shortcut that is in the menu, not on the header. */
const folded = (key: string) => !!props.shortcuts?.includes(key) && !visible(key)
const attention = (key: string | undefined) => (key ? props.attention?.[key] : undefined)
const menuAttention = (...tones: HeaderAttention[]) =>
  Object.entries(props.attention ?? {}).some(
    ([key, value]) => !!value && tones.includes(value) && folded(key),
  )
// A menu item marks it with its dot alone: only the dot of a live one breathes.
const attentionClass = { unseen: 'has-draft', live: 'has-on has-live', on: 'has-on' } as const
const menu = computed<DropdownMenuItem[][]>(() =>
  [
    [
      ...(!visible('add')
        ? [
            {
              label: props.addLabel,
              icon: props.addIcon || 'i-lucide-layers',
              onSelect: () => emit('add'),
            },
          ]
        : []),
      ...(props.removable && props.expanded
        ? [
            {
              label: props.removeLabel || t('common.close'),
              icon: 'i-lucide-x',
              onSelect: () => emit('remove'),
            },
          ]
        : []),
    ],
    props.items
      .filter((item) => !item.slot || !props.shortcuts?.includes(item.slot) || folded(item.slot))
      .map((item) => {
        const tone = attention(item.slot)
        return tone ? { ...item, class: [item.class, attentionClass[tone]] } : item
      }),
  ].filter((group) => group.length),
)
const triggerButton = ref<{ $el: HTMLElement }>()
const { open, content, ui } = useCardSurface({
  trigger: computed(() => triggerButton.value?.$el),
  mobile: () => !!props.mobile,
  items: () => menu.value,
  content: { side: 'bottom', align: 'end' },
  ui: { content: 'card-action-menu min-w-[160px]' },
})
</script>

<template>
  <div
    ref="root"
    v-card-control
    class="card-header-actions"
    :class="{ 'card-header-touch': mobile }"
    @click.stop
  >
    <!-- Every header action is a ghost UButton that turns primary (the card's color) while active;
         a focused phone card gives each a 44px touch target. -->
    <UTheme
      :props="{
        button: {
          color: 'neutral',
          variant: 'ghost',
          activeColor: 'primary',
          activeVariant: 'soft',
          size: mobile ? 'xl' : 'md',
          square: true,
          class: mobile ? 'min-w-[44px] min-h-[44px] flex-none justify-center' : undefined,
        },
      }"
    >
      <ToolTransition :still="mobile"
        ><template v-for="key in shortcuts" :key="key"
          ><slot v-if="visible(key) && !trailing?.includes(key)" :name="key" /></template
      ></ToolTransition>
      <ToolTransition :still="mobile"
        ><template v-for="key in trailing" :key="key"
          ><slot v-if="shortcuts?.includes(key) && visible(key)" :name="key" /></template
      ></ToolTransition>
      <!-- Add comes after the trailing shortcuts: a card's own membership is worth less than what
           it is doing now (a recording, a draft). A card with a membership menu hands its trigger. -->
      <slot v-if="visible('add')" name="add">
        <UButton
          class="card-add"
          :icon="addIcon || 'i-lucide-layers'"
          :title="addLabel"
          :aria-label="addLabel"
          @click="emit('add')"
        />
      </slot>
      <UDropdownMenu v-model:open="open" :modal="false" :items="menu" :content="content" :ui="ui">
        <UButton
          ref="triggerButton"
          class="card-more"
          :class="{ 'has-draft': menuAttention('unseen') }"
          icon="i-lucide-ellipsis"
          :active="open"
          :aria-label="moreLabel || t('common.more')"
          :title="moreLabel || t('common.more')"
          ><span
            v-if="menuAttention('live', 'on')"
            class="card-on-dot"
            :class="{ 'live-pulse': menuAttention('live') }"
            aria-hidden="true"
        /></UButton>
      </UDropdownMenu>
      <UButton
        class="card-maximize"
        :icon="expanded ? 'i-lucide-minimize' : 'i-lucide-maximize'"
        :disabled="disabled"
        :title="
          expanded
            ? restoreLabel || t('common.returnToCanvas')
            : maximizeLabel || t('common.maximize')
        "
        :aria-label="
          expanded
            ? restoreLabel || t('common.returnToCanvas')
            : maximizeLabel || t('common.maximize')
        "
        @click="emit('toggle')"
      />
      <UButton
        v-if="removable && !expanded"
        class="card-remove"
        icon="i-lucide-x"
        :title="removeLabel || t('common.close')"
        :aria-label="removeLabel || t('common.close')"
        @click="emit('remove')"
      />
    </UTheme>
  </div>
</template>

<style>
.card-header-actions {
  /* A shortcut that leaves holds its place (ToolTransition) while the others slide over. */
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration);
}
/* A card shows its actions while it is active (useCardActive), maximized, under the pointer, or on
   a touch layout; one card is not active in one way and selected in another. A recorded window's
   card shows them always: its record button says so to everyone who sees it. */
:is(.terminal-card, .note-card, .file-card).card-active .card-header-actions,
.terminal-card:is(.focused, .recorded) .card-header-actions,
.card-focused .card-header-actions,
.mobile-layout .card-header-actions {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: hover) {
  :is(.terminal-card, .note-card, .file-card):hover .card-header-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
/* A touch header's actions fill its trailing half, which decides how many shortcuts show. */
.card-header-touch {
  flex: 1 1 auto;
  gap: 0;
  justify-content: flex-end;
  min-width: 0;
}
/* One dot marks something unseen (a draft, new Assets): on its shortcut, on the menu while the
   shortcut is in it, and on its item there. Something live (a recording) has its own: red and
   breathing, at the bottom corner, so the two can show at once. */
/* At the icon's corner, whatever the button's size: a touch target is wider than its icon. */
/* The icon is Nuxt UI's: md (size-5) on a card header, xl (size-6) on a touch one. */
.card-header-actions :is(.has-draft, .card-more) {
  position: relative;
  --dot-icon: 1.25rem;
}
.card-header-touch :is(.has-draft, .card-more) {
  --dot-icon: 1.5rem;
}
.card-on-dot {
  position: absolute;
  top: calc(50% + var(--dot-icon) / 2 - 3px);
  left: calc(50% + var(--dot-icon) / 2 - 3px);
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ui-error);
}
.card-header-actions .has-draft::after {
  content: '';
  position: absolute;
  top: calc(50% - var(--dot-icon) / 2 - 2px);
  left: calc(50% + var(--dot-icon) / 2 - 3px);
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ui-primary);
}
.card-action-menu .has-draft::after {
  content: '';
  flex: none;
  width: 5px;
  height: 5px;
  margin-inline-start: auto;
  border-radius: 50%;
  background: var(--ui-primary);
}
.card-action-menu .has-on::after {
  content: '';
  flex: none;
  width: 5px;
  height: 5px;
  margin-inline-start: auto;
  border-radius: 50%;
  background: var(--ui-error);
}
@media (prefers-reduced-motion: reduce) {
  .card-header-actions {
    transition: none;
  }
}
</style>
