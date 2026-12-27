<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UContextMenu, { type ContextMenuItem } from '@nuxt/ui/components/ContextMenu.vue'
import PaneActionDialog from './PaneActionDialog.vue'
import { focusOrigins, rememberOrigins } from '../../composables/focus-origins'
import { notify } from '../../composables/notify'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import type { TerminalHandle } from '../../composables/terminal/terminal-mount'
import { workingDirectoryAction } from '../../composables/workspace/window-actions'
import type { PaneAction, PaneContext } from '../../../../shared/pane-context'

const { terminal, host, terminalId } = defineProps<{
  terminalId: string
  host: HTMLElement
  terminal: TerminalHandle
}>()
const { t } = useI18n()
const open = ref(false),
  loading = ref(false),
  busy = ref(false)
/** The pane the menu was opened on. */
const pane = shallowRef<PaneContext>()
const dialog = ref<'rename' | 'close'>()
const point = ref({ x: 0, y: 0 })
const menu = shallowRef<HTMLElement>()
const dismiss = usePointerDismiss(open, menu)
let request: AbortController | undefined
let mounted = true

async function locate() {
  request?.abort()
  const current = (request = new AbortController())
  pane.value = undefined
  loading.value = true
  try {
    const target = await terminal.paneContext(point.value.x, point.value.y, current.signal)
    if (current.signal.aborted) return
    if (target) pane.value = target
    else open.value = false
  } catch {
    // An open menu without a pane offers a retry.
  } finally {
    if (request === current) loading.value = false
  }
}
function show(event: MouseEvent) {
  event.preventDefault()
  event.stopImmediatePropagation()
  if (!terminal.allowsContextMenu() || busy.value) return
  point.value = { x: event.clientX, y: event.clientY }
  open.value = true
  void locate()
}
useEventListener(() => host, 'contextmenu', show, { capture: true })
watch(open, (value) => {
  if (!value) request?.abort()
})
onBeforeUnmount(() => {
  mounted = false
  request?.abort()
})

async function perform(command: PaneAction) {
  if (!pane.value || busy.value) return
  busy.value = true
  try {
    await terminal.paneAction(pane.value, command)
  } catch (reason) {
    if (mounted) notify.error(reason)
  } finally {
    busy.value = false
  }
}
const items = computed<ContextMenuItem[]>(() => {
  if (loading.value || busy.value)
    return [{ label: t('common.loading'), icon: 'i-lucide-loader-circle', disabled: true }]
  if (!pane.value)
    return [
      { label: t('terminal.paneMenu.unavailable'), disabled: true },
      {
        label: t('common.retry'),
        icon: 'i-lucide-refresh-cw',
        onSelect: (event) => {
          event.preventDefault()
          void locate()
        },
      },
    ]
  return [
    workingDirectoryAction(terminalId, pane.value),
    {
      label: t('terminal.paneMenu.rename'),
      icon: 'i-lucide-pencil',
      onSelect: () => (dialog.value = 'rename'),
    },
    {
      label: t('terminal.paneMenu.splitRight'),
      icon: 'i-lucide-columns-2',
      onSelect: () => perform({ action: 'split-right' }),
    },
    {
      label: t('terminal.paneMenu.splitDown'),
      icon: 'i-lucide-rows-2',
      onSelect: () => perform({ action: 'split-down' }),
    },
    {
      label: t('terminal.paneMenu.zoom'),
      icon: 'i-lucide-maximize',
      onSelect: () => perform({ action: 'zoom' }),
    },
    {
      label: t('terminal.paneMenu.close'),
      icon: 'i-lucide-x',
      color: 'error',
      onSelect: () => (dialog.value = 'close'),
    },
  ]
})
const content = computed(() => ({
  reference: { getBoundingClientRect: () => new DOMRect(point.value.x, point.value.y, 0, 0) },
  ...dismiss,
  onOpenAutoFocus(event: Event) {
    if (!(event.target instanceof HTMLElement)) return
    menu.value = event.target
    rememberOrigins(event.target, focusOrigins())
  },
}))
</script>

<template>
  <UContextMenu
    v-model:open="open"
    :items="items"
    :modal="false"
    :content="content"
    :ui="{ content: 'pane-context-menu w-48 max-w-[calc(var(--ui-viewport-width)-1rem)]' }"
  />
  <PaneActionDialog
    v-if="dialog && pane"
    :action="dialog"
    :pane="pane"
    :terminal="terminal"
    @close="dialog = undefined"
  />
</template>
