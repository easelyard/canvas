<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UPagination from '@nuxt/ui/components/Pagination.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import { pageSizes } from '../../../../shared/paging'

// A Feature list's pager, in its page's footer: the pages, and how many rows each holds. It shows
// only for a list longer than the smallest page, so its page never has an empty footer to hide.
const props = defineProps<{
  total: number
  compact?: boolean
  sizeLabel: string
  /** The list is asking for another page: the pager says so and holds its controls. */
  busy?: boolean
}>()
const page = defineModel<number>('page', { required: true })
const size = defineModel<number>('size', { required: true })
const { t } = useI18n()
const shown = computed(() => props.total > pageSizes[0])
const sizes = computed(() =>
  pageSizes.map((value) => ({
    value: value as number,
    label: t('common.perPage', { count: value }),
  })),
)
</script>

<template>
  <template v-if="shown">
    <span v-if="busy" class="feature-pager-busy" role="status" :aria-label="t('common.loading')">
      <UIcon name="i-lucide-loader-circle" class="size-3.5 motion-safe:animate-spin" />
    </span>
    <UPagination
      v-model:page="page"
      :total="total"
      :items-per-page="size"
      :sibling-count="compact ? 0 : 1"
      :disabled="busy"
      size="sm"
      color="neutral"
      variant="ghost"
      active-color="neutral"
      active-variant="soft"
      show-edges
    />
    <USelect
      v-model="size"
      :items="sizes"
      :disabled="busy"
      size="sm"
      :aria-label="sizeLabel"
      class="feature-pager-size"
    />
  </template>
</template>

<style scoped>
.feature-pager-size {
  width: 8rem;
}
.feature-pager-busy {
  display: inline-flex;
  color: var(--ui-text-muted);
}
</style>
