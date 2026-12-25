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
const stylesReady = shallowRef(false)

// Register the already loaded faces before CSS can request them in this document.
watch(contentFontStyle, () => shareContentFonts(host.fonts), { immediate: true, flush: 'sync' })

function rewriteUrls(css: string, base: string) {
  return css.replace(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gu,
    (match, double: string | undefined, single: string | undefined, bare: string | undefined) => {
      const value = double ?? single ?? bare
      if (!value || value.startsWith('#') || value.startsWith('data:')) return match
      try {
        return `url(${JSON.stringify(new URL(value, base).href)})`
      } catch {
        return match
      }
    },
  )
}

/** A loaded same-origin style sheet as text, with relative URLs resolved against the sheet. */
function sheetText(sheet: CSSStyleSheet) {
  let rules: CSSRuleList
  try {
    rules = sheet.cssRules
  } catch {
    return undefined
  }
  const base = sheet.href ?? document.baseURI
  return [...rules].map((rule) => rewriteUrls(rule.cssText, base)).join('\n')
}

function copyStyle(node: Element): Node {
  if (node instanceof HTMLLinkElement) {
    const text = node.sheet ? sheetText(node.sheet) : undefined
    if (text !== undefined) {
      const style = host.createElement('style')
      style.textContent = text
      if (node.media && node.media !== 'all') style.media = node.media
      return style
    }
  }
  return node.cloneNode(true)
}

// Vite can add style sheets as editors and previews load. A loaded sheet is copied as text so
// the detached document never waits for a second network request before its card can paint.
const styles = new Map<Element, Node>()
const loading = new Map<Element, () => void>()
const pending = new Set<Promise<void>>()
function syncStyles() {
  for (const [node, copy] of styles)
    if (!node.isConnected) {
      host.head.removeChild(copy)
      styles.delete(node)
      loading.get(node)?.()
      loading.delete(node)
    }
  for (const node of document.head.querySelectorAll('style,link[rel="stylesheet"]')) {
    if (styles.has(node)) continue
    const copy = copyStyle(node)
    styles.set(node, copy)
    if (copy.nodeName === 'LINK') {
      const loaded = new Promise<void>((resolve) => {
        const done = () => {
          copy.removeEventListener('load', done)
          copy.removeEventListener('error', done)
          loading.delete(node)
          resolve()
        }
        copy.addEventListener('load', done)
        copy.addEventListener('error', done)
        loading.set(node, done)
      })
      pending.add(loaded)
      void loaded.then(() => {
        pending.delete(loaded)
        if (!pending.size) stylesReady.value = true
      })
    }
    host.head.appendChild(copy)
  }
  if (!pending.size) stylesReady.value = true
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
        v-if="pip.current.value && pip.card.value && portal && stylesReady"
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
