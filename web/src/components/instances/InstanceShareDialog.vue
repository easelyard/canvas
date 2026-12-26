<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { copyText } from '../../composables/clipboard'
import { activeInstance } from '../../composables/instances/instances'
import { useSessionStore } from '../../stores/session'
import { formatInstanceLink } from '../../utils/instances/instance-url'
import UModal from '../CanvasModal.vue'

// The link that opens this instance's sign-in form on another device, and its QR code.
const { t } = useI18n()
const session = useSessionStore()
const link = computed(() =>
  formatInstanceLink(new URL(import.meta.env.BASE_URL, location.href).href, {
    base: activeInstance.value.base,
    name: activeInstance.value.name,
    username: session.username,
  }),
)
const image = ref(''),
  failed = ref(false),
  retry = ref(0)

watch(
  [link, retry],
  async ([link], _, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    image.value = ''
    failed.value = false
    try {
      const { toDataURL } = await import('qrcode')
      const data = await toDataURL(link, {
        errorCorrectionLevel: 'M',
        margin: 4,
        scale: 8,
        color: { dark: '#111111', light: '#ffffff' },
      })
      if (current) image.value = data
    } catch {
      if (current) failed.value = true
    }
  },
  { immediate: true },
)

function copy() {
  void copyText(link.value)
}
</script>

<template>
  <UModal :title="t('instances.share')" :ui="{ content: '[--dialog-width:28rem]' }">
    <template #body>
      <div class="instance-qr-share flex flex-col items-center gap-4">
        <div
          class="instance-qr-image grid aspect-square w-[min(100%,17.5rem)] place-items-center overflow-hidden rounded-md bg-paper text-inverted"
          :aria-busy="!image && !failed"
        >
          <img
            v-if="image"
            class="block size-full object-contain [image-rendering:pixelated]"
            :src="image"
            :alt="t('instances.share')"
            draggable="false"
          />
          <div
            v-else-if="failed"
            class="flex flex-col items-center gap-3 p-5 text-center text-sm"
            role="alert"
          >
            <span>{{ t('instances.qrFailed') }}</span>
            <UButton color="neutral" variant="outline" @click="retry++">
              {{ t('common.retry') }}
            </UButton>
          </div>
          <span v-else class="p-5 text-sm" role="status">{{ t('common.loading') }}</span>
        </div>
        <div class="flex w-full min-w-0 flex-col items-center gap-1 text-center text-sm">
          <strong class="max-w-full [overflow-wrap:anywhere]">{{ activeInstance.name }}</strong>
          <span class="max-w-full text-muted [overflow-wrap:anywhere]">{{ session.username }}</span>
          <div class="mt-2 flex w-full items-center gap-1.5 text-left text-muted">
            <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">{{ activeInstance.base }}</span>
            <UButton
              type="button"
              icon="i-lucide-copy"
              color="neutral"
              variant="ghost"
              square
              class="shrink-0"
              :aria-label="t('instances.copyLink')"
              :title="t('instances.copyLink')"
              @click="copy"
            />
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
