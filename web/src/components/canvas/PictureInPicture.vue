<script setup lang="ts">
import { provide, shallowRef, watch } from 'vue'
import { useMutationObserver, useEventListener } from '@vueuse/core'
import { portalTargetInjectionKey } from '@nuxt/ui/composables/usePortal'
import { provideCardWindow } from '../../composables/document-focus'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { appliedContentFont, contentFontStyle } from '../../composables/settings/content-font'
import { useTerminalWindow } from '../../composables/terminal/terminals'
import { shareContentFonts } from '../../utils/settings/fonts'
import ExpandedCard from './ExpandedCard.vue'

const { target } = defineProps<{ target: Window }>()
const { pip, focus } = useCanvasScene()
const host = target.document
provideCardWindow(target)
const portal = shallowRef<HTMLElement | false>(false)
provide(portalTargetInjectionKey, portal)

// Register the already loaded faces before CSS can request them in this document.
watch(contentFontStyle, () => shareContentFonts(host.fonts), { immediate: true, flush: 'sync' })

// Vite can add style sheets as editors and previews load.
const styles = new Map<Element, Node>()
function syncStyles() {
  const nodes = document.head.querySelectorAll('style,link[rel="stylesheet"]')
  for (const [node, copy] of styles)
    if (!node.isConnected) {
      host.head.removeChild(copy)
      styles.delete(node)
    }
  for (const node of nodes)
    if (!styles.has(node)) styles.set(node, host.head.appendChild(node.cloneNode(true)))
}
syncStyles()
useMutationObserver(document.head, syncStyles, { childList: true })
function syncTheme() {
  for (const key of ['class', 'style', 'lang', 'dir'])
    host.documentElement.setAttribute(key, document.documentElement.getAttribute(key) ?? '')
}
syncTheme()
useMutationObserver(document.documentElement, syncTheme, { attributes: true })
host.title = 'Canvas'
useEventListener(host, 'pointerdown', focus.activate, { capture: true })
useEventListener(host, 'mousedown', focus.holdFocus, { capture: true })
useTerminalWindow(target)
</script>
<template>
  <Teleport :to="host.body">
    <div class="pip-host" :style="contentFontStyle" :data-content-font="appliedContentFont">
      <div :ref="(el) => (portal = (el as HTMLElement) || false)" class="overlay-root" />
      <ExpandedCard
        v-if="pip.current.value && pip.card.value && portal"
        :key="pip.card.value.id"
        :node="pip.card.value"
        :source="pip.current.value.source"
      />
    </div>
  </Teleport>
</template>
<style scoped>
.pip-host {
  position: fixed;
  inset: 0;
  --window-controls-height: 0px;
}
.pip-host > :deep(.canvas-card) {
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
</style>
