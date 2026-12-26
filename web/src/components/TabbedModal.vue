<script setup lang="ts">
import { useTemplateRef } from 'vue'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import UModal from './CanvasModal.vue'
import EasedHeight from './EasedHeight.vue'
import ToolTransition from './ToolTransition.vue'

// A dialog of a few tabs, each filled by the slot its value names. Footer buttons that differ
// between tabs have keys, and fade as the tabs change.
const { tabs } = defineProps<{
  tabs: { label: string; value: string; disabled?: boolean }[]
}>()
const tab = defineModel<string>({ required: true })
const strip = useTemplateRef<{ $el: HTMLElement }>('strip')
function showFromTop() {
  strip.value?.$el.closest('[data-slot=body]')?.scrollTo({ top: 0 })
}
</script>

<template>
  <UModal
    :ui="{
      content: '[--dialog-width:28rem]',
      header: 'border-b-0 pb-2 sm:pb-2',
      body: 'p-0 sm:p-0',
      footer: 'relative',
    }"
  >
    <template #body>
      <EasedHeight>
        <!-- The tab strip is the header's divider: it spans the dialog edge to edge, its labels
             start in the title's column, and the underline is exactly as wide as its label. Only
             the panel shown is mounted: a control never measures itself while hidden, so it
             appears where it belongs rather than animating from nothing. -->
        <UTabs
          ref="strip"
          v-model="tab"
          :items="tabs.map((item) => ({ ...item, slot: item.value }))"
          unmount-on-hide
          variant="link"
          :ui="{
            root: 'items-stretch',
            list: 'gap-5 px-4 py-0 sm:px-6',
            content: 'px-4 pb-4 pt-3 sm:px-6 sm:pb-6 sm:pt-4',
            trigger: 'px-0 py-2.5',
          }"
          @update:model-value="showFromTop"
        >
          <template v-for="{ value } in tabs" :key="value" #[value]>
            <slot :name="value" />
          </template>
        </UTabs>
      </EasedHeight>
    </template>
    <template #footer>
      <ToolTransition fade><slot name="footer" /></ToolTransition>
    </template>
  </UModal>
</template>
