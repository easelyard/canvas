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

function styleElement(text: string, media?: string) {
  const style = host.createElement('style')
  style.textContent = text
  if (media && media !== 'all') style.media = media
  return style
}

function sameOrigin(url: string) {
  try {
    return new URL(url, document.baseURI).origin === location.origin
  } catch {
    return false
  }
}

interface StyleEntry {
  copy?: Node
  cancel?: () => void
}

// Vite adds a style sheet when the editor or preview that needs it loads, which can be after this
// window opens. A same-origin sheet is copied as text so this document never fetches it again;
// the card waits only for a sheet this document itself has to load (a cross-origin one).
const styles = new Map<Element, StyleEntry>()
const pending = new Set<Promise<void>>()

function appendCopy(entry: StyleEntry, copy: Node) {
  if (entry.copy?.parentNode === host.head) host.head.replaceChild(copy, entry.copy)
  else host.head.appendChild(copy)
  entry.copy = copy
}

function settle(ready: Promise<void>) {
  pending.add(ready)
  void ready.then(() => {
    pending.delete(ready)
    if (!pending.size) stylesReady.value = true
  })
}

function waitForClone(copy: HTMLLinkElement, entry: StyleEntry) {
  let resolve!: () => void
  const ready = new Promise<void>((done) => (resolve = done))
  const finish = () => {
    if (entry.cancel !== finish) return
    entry.cancel = undefined
    copy.removeEventListener('load', finish)
    copy.removeEventListener('error', finish)
    resolve()
  }
  entry.cancel = finish
  copy.addEventListener('load', finish)
  copy.addEventListener('error', finish)
  appendCopy(entry, copy)
  settle(ready)
}

function mirrorLink(node: HTMLLinkElement, entry: StyleEntry) {
  const text = node.sheet ? sheetText(node.sheet) : undefined
  if (text !== undefined) {
    appendCopy(entry, styleElement(text, node.media))
    return
  }
  if (node.sheet || !sameOrigin(node.href)) {
    // A loaded sheet this document cannot read, or one still loading off-origin: the clone loads it.
    waitForClone(node.cloneNode(true) as HTMLLinkElement, entry)
    return
  }
  // A same-origin sheet still loading in the main document: copy it as text once it arrives.
  // The card does not wait for it; the main document's own component is not shown before it.
  const finish = () => {
    if (entry.cancel !== finish) return
    entry.cancel = undefined
    node.removeEventListener('load', finish)
    node.removeEventListener('error', finish)
    if (styles.get(node) !== entry) return
    const loaded = node.sheet ? sheetText(node.sheet) : undefined
    if (loaded !== undefined) appendCopy(entry, styleElement(loaded, node.media))
  }
  entry.cancel = finish
  node.addEventListener('load', finish)
  node.addEventListener('error', finish)
}

function removeStyle(node: Element, entry: StyleEntry) {
  styles.delete(node)
  entry.cancel?.()
  if (entry.copy?.parentNode === host.head) host.head.removeChild(entry.copy)
}

function syncStyles() {
  for (const [node, entry] of styles) if (!node.isConnected) removeStyle(node, entry)
  for (const node of document.head.querySelectorAll('style,link[rel="stylesheet"]')) {
    const entry = styles.get(node)
    if (entry) {
      if (node.localName === 'style' && entry.copy && entry.copy.textContent !== node.textContent)
        entry.copy.textContent = node.textContent
      continue
    }
    const next: StyleEntry = {}
    styles.set(node, next)
    if (node.localName === 'style') appendCopy(next, node.cloneNode(true))
    else if (node instanceof HTMLLinkElement) mirrorLink(node, next)
  }
  if (!pending.size) stylesReady.value = true
}
syncStyles()
useMutationObserver(document.head, syncStyles, {
  childList: true,
  subtree: true,
  characterData: true,
})

/** The root's theme, locale and viewport state belong to the card in either window. */
function syncRoot() {
  const from = document.documentElement
  const to = host.documentElement
  for (const name of to.getAttributeNames()) if (!from.hasAttribute(name)) to.removeAttribute(name)
  for (const { name, value } of from.attributes)
    if (to.getAttribute(name) !== value) to.setAttribute(name, value)
}
syncRoot()
useMutationObserver(document.documentElement, syncRoot, { attributes: true })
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
  --card-radius: 0px;
  padding: 0;
  box-shadow: none;
}
.pip-host > :deep(.canvas-card)::after {
  display: none;
}
</style>
