<script lang="ts">
import { shallowRef } from 'vue'

// The icon set loads once, on the first icon shown, for every icon; until then icons are blank.
const icons = shallowRef<typeof import('../../utils/files/file-icons')>()
let loading: Promise<void> | undefined
const load = () =>
  (loading ??= import('../../utils/files/file-icons').then(
    (module) => {
      icons.value = module
    },
    // The next icon shown tries again.
    () => {
      loading = undefined
    },
  ))
</script>

<script setup lang="ts">
import { computed } from 'vue'

const {
  name,
  size = 16,
  open,
} = defineProps<{
  name: string
  size?: number | string
  open?: boolean
}>()
void load()
const dimension = computed(() => (typeof size === 'number' ? `${size}px` : size))
const style = computed(() => {
  const icon = icons.value?.fileIconUrls(name, open)
  return {
    width: dimension.value,
    height: dimension.value,
    '--file-icon': icon && `url("${icon.dark}")`,
    '--file-icon-light': icon?.light && `url("${icon.light}")`,
  }
})
</script>

<template>
  <span
    class="inline-block flex-none align-middle bg-center bg-contain bg-no-repeat bg-[image:var(--file-icon-light,var(--file-icon))] dark:bg-(image:--file-icon)"
    aria-hidden="true"
    :style="style"
  />
</template>
