<script lang="ts">
import { shallowRef } from 'vue'

// The icon set loads once, on the first icon shown, for every icon after it; until then an icon
// is blank, as it was while each one loaded the set for itself.
const icons = shallowRef<typeof import('../../utils/files/file-icons')>()
let loading: Promise<void> | undefined
const load = () =>
  (loading ??= import('../../utils/files/file-icons').then((module) => {
    icons.value = module
  }))
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{ name: string; size?: number | string; open?: boolean }>(),
  {
    size: 16,
  },
)
void load()
const dimension = computed(() => (typeof props.size === 'number' ? `${props.size}px` : props.size))
const style = computed(() => {
  const url = icons.value?.fileIconUrl(props.name, props.open)
  return {
    width: dimension.value,
    height: dimension.value,
    backgroundImage: url && `url("${url}")`,
  }
})
</script>

<template>
  <span
    class="inline-block flex-none align-middle bg-center bg-contain bg-no-repeat"
    aria-hidden="true"
    :style="style"
  />
</template>
