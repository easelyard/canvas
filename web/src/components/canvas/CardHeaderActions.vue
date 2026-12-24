<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import { computed, ref, useTemplateRef } from 'vue'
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

export interface CardActions {
  items: DropdownMenuItem[]
  shortcuts?: string[]
  /** The order shortcuts take a touch header's places in; an array is a group. */
  priority?: HeaderOrder
  /** Shortcuts drawn after the others, nearest the menu. */
  trailing?: string[]
  /** Shortcuts that mark something: unseen (a draft, new Assets) or live (a recording). */
  attention?: Partial<Record<string, HeaderAttention>>
  /**
   * Offer the canvases this card is on, first in its menu. A terminal's menu carries them with the
   * rest of its window's actions (useWindowActions), so only a note or an Asset asks for it here.
   */
  canvases?: boolean
  /** The words for removing the card; without them it cannot be removed. */
  remove?: string
  disabled?: boolean
  moreLabel?: string
  /** Mount them on the card's first use (CanvasCard). */
  lazy?: boolean
}

// A card's actions: its shortcuts, the menu with everything else (including the canvases it is on),
// maximize or restore, and, on a card that is not maximized, remove. A maximized card is all of the
// screen, where a cross reads as closing the view: there it is the menu's Remove. On a touch header
// (mobile) shortcuts show by the one capacity rule (useHeaderCapacity); a shortcut that marks
// something (attention) marks its menu and its menu item while it is there: something unseen with
// a dot at the top, something going on, such as a recording, with a red dot at the bottom,
// which breathes while it is live.
const props = defineProps<CardActions & { expanded: boolean; mobile?: boolean; pip?: boolean }>()
const emit = defineEmits<{ canvases: []; detach: []; toggle: []; remove: [] }>()
const { t } = useI18n()
const root = ref<HTMLElement>()
/** The order the shortcuts fold in. */
const order = computed<HeaderOrder>(() => props.priority ?? props.shortcuts ?? [])
const visible = useHeaderCapacity(root, {
  touch: () => !!props.mobile,
  shortcuts: () => props.shortcuts ?? [],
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
const attentionClass = { unseen: 'has-unseen', live: 'has-on has-live', on: 'has-on' } as const
const detach = computed<DropdownMenuItem[]>(() =>
  props.pip
    ? [
        {
          label: t('app.pictureInPicture'),
          icon: 'i-lucide-picture-in-picture-2',
          disabled: props.disabled,
          onSelect: () => emit('detach'),
        },
      ]
    : [],
)
const menu = computed<DropdownMenuItem[][]>(() =>
  [
    [
      // The canvases this card is on are a label of it, not an action of the moment: they sit in
      // the menu, labelled, as rename and close do.
      ...(props.canvases
        ? [
            {
              label: t('app.canvases'),
              icon: 'i-lucide-layout-grid',
              onSelect: () => emit('canvases'),
            },
          ]
        : []),
      ...(props.canvases ? detach.value : []),
      ...(props.remove && props.expanded
        ? [
            {
              label: props.remove,
              icon: 'i-lucide-x',
              onSelect: () => emit('remove'),
            },
          ]
        : []),
    ],
    props.items
      .filter((item) => !item.slot || !props.shortcuts?.includes(item.slot) || folded(item.slot))
      .flatMap((item) => (item.slot === 'canvases' ? [item, ...detach.value] : [item]))
      .map((item) => {
        const tone = attention(item.slot)
        return tone ? { ...item, class: [item.class, attentionClass[tone]] } : item
      }),
  ].filter((group) => group.length),
)
const triggerButton = useTemplateRef('triggerButton')
const { open, surface } = useCardSurface({
  trigger: triggerButton,
  mobile: () => !!props.mobile,
  items: () => menu.value,
  content: { side: 'bottom', align: 'end' },
  ui: { content: 'card-action-menu min-w-40' },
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
          size: 'md',
          square: true,
          class: mobile ? 'touch-target flex-none' : undefined,
        },
      }"
    >
      <ToolTransition :still="mobile">
        <template v-for="key in shortcuts" :key="key">
          <slot v-if="visible(key) && !trailing?.includes(key)" :name="key" />
        </template>
      </ToolTransition>
      <ToolTransition :still="mobile">
        <template v-for="key in trailing" :key="key">
          <slot v-if="shortcuts?.includes(key) && visible(key)" :name="key" />
        </template>
      </ToolTransition>
      <UDropdownMenu v-bind="surface" :items="menu">
        <UButton
          ref="triggerButton"
          class="card-more"
          :class="{ 'has-unseen': menuAttention('unseen') }"
          icon="i-lucide-ellipsis"
          :active="open"
          :aria-label="moreLabel || t('common.more')"
          :title="moreLabel || t('common.more')"
        >
          <span
            v-if="menuAttention('live', 'on')"
            class="card-on-dot"
            :class="{ 'live-pulse': menuAttention('live') }"
            aria-hidden="true"
          />
        </UButton>
      </UDropdownMenu>
      <UButton
        class="card-maximize"
        :icon="expanded ? 'i-lucide-minimize' : 'i-lucide-maximize'"
        :disabled="disabled"
        :title="t(expanded ? 'common.returnToCanvas' : 'common.maximize')"
        :aria-label="t(expanded ? 'common.returnToCanvas' : 'common.maximize')"
        @click="emit('toggle')"
      />
      <UButton
        v-if="remove && !expanded"
        class="card-remove"
        icon="i-lucide-x"
        :title="remove"
        :aria-label="remove"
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
  gap: 0.25rem;
  margin-left: auto;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration);
}
/* A card shows its actions while it is active (useCardActive), maximized, under the pointer, or on
   a touch layout; one card is not active in one way and selected in another. A recorded window's
   card shows them always: its record button says so to everyone who sees it. */
.canvas-card:is(.card-active, .recorded, .closed) .card-header-actions,
.card-focused .card-header-actions,
.mobile-layout .card-header-actions {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: hover) {
  .canvas-card:hover .card-header-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
/* Actions mounted on a card's first use fade in as the others do. */
@starting-style {
  .canvas-card:not(.card-focused, .recorded, .closed) .card-header-actions {
    opacity: 0;
  }
}
/* A touch header's actions fill its trailing half, which decides how many shortcuts show. */
.card-header-touch {
  flex: 1 1 auto;
  gap: 0;
  justify-content: flex-end;
  min-width: 0;
}
/* Two dots, each in a colour of its own that no card's colour changes. One marks something unseen (a
   draft, new Assets): on its shortcut, on the menu while the shortcut is in it, and on its item
   there. The other marks a recording, red, at the bottom corner so the two can show at once; it
   breathes while live. */
.card-header-actions .has-unseen::after,
.card-action-menu :is(.has-unseen, .has-on)::after,
.card-on-dot {
  content: '';
  flex: none;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--unseen);
}
.card-action-menu .has-on::after,
.card-on-dot {
  background: var(--ui-error);
}
.card-action-menu :is(.has-unseen, .has-on)::after {
  margin-inline-start: auto;
}
/* At the icon's corner, whatever the button's size: a touch target is wider than its icon. */
.card-header-actions :is(.has-unseen, .card-more) {
  position: relative;
  --dot-icon: 1.25rem; /* Nuxt UI's md icon (size-5). */
}
.card-header-actions .has-unseen::after,
.card-on-dot {
  position: absolute;
  left: calc(50% + var(--dot-icon) / 2 - 0.25rem);
}
.card-header-actions .has-unseen::after {
  top: calc(50% - var(--dot-icon) / 2 - 0.125rem);
}
.card-on-dot {
  top: calc(50% + var(--dot-icon) / 2 - 0.25rem);
}
@media (prefers-reduced-motion: reduce) {
  .card-header-actions {
    transition: none;
  }
}
</style>
