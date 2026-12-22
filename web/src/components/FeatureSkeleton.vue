<script setup lang="ts">
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

// A list on its way: the shape of what will come, drawn faintly. It waits a moment before it
// shows, so a quick answer never flashes a placeholder; a slow one says at once what it waits for.
// A caller that has already spent that moment (a chunk load before the request) passes 0 and it
// shows at once.
const props = withDefaults(
  defineProps<{
    /** A page of rows, or a page of cards. */
    variant?: 'row' | 'card'
    rows?: number
    delay?: number
    /** The bars sit on a raised surface (drop-down, panel, dialog), so they take a lighter tone. */
    raised?: boolean
  }>(),
  { variant: 'row', rows: 4, delay: 150 },
)
const { t } = useI18n()
// A card draws its own raised surface, so its bars need the raised tone as well.
const bar = props.raised || props.variant === 'card' ? 'skeleton-raised' : undefined
const shown = ref(props.delay <= 0)
let timer: ReturnType<typeof setTimeout> | undefined
onMounted(() => {
  if (!shown.value) timer = setTimeout(() => (shown.value = true), props.delay)
})
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div
    v-if="shown"
    class="feature-skeleton"
    :class="variant"
    role="status"
    aria-busy="true"
    :aria-label="t('common.loading')"
  >
    <div v-for="index in rows" :key="index" class="feature-skeleton-item" aria-hidden="true">
      <template v-if="variant === 'row'">
        <USkeleton :class="['h-3 w-20', bar]" />
        <USkeleton :class="['h-3', bar, index % 2 ? 'w-2/3' : 'w-5/6']" />
      </template>
      <template v-else>
        <USkeleton :class="['h-3 w-1/3', bar]" />
        <USkeleton :class="['h-3 w-2/3', bar]" />
        <USkeleton :class="['h-3 w-1/2', bar]" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.feature-skeleton {
  display: grid;
  padding: 0.5rem var(--feature-page-gutter, 1rem) 1.25rem;
}
.feature-skeleton.row {
  gap: 0;
}
.feature-skeleton.row .feature-skeleton-item {
  display: grid;
  grid-template-columns: 5rem minmax(0, 1fr);
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--ui-border);
}
.feature-skeleton.card {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  align-items: stretch;
  gap: 0.75rem;
}
.feature-skeleton.card .feature-skeleton-item {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
</style>
