<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type QrScanner from 'qr-scanner'
import { parseInstanceLink, type InstanceLink } from '../../utils/instances/instance-url'
import UModal from '../CanvasModal.vue'
import ErrorAlert from '../ErrorAlert.vue'

// Reads a shared instance link from the camera or a picture, and closes with it.
const emit = defineEmits<{ close: [link?: InstanceLink] }>()
const { t } = useI18n()
const visibility = useDocumentVisibility()
const video = useTemplateRef('video')
const fileInput = useTemplateRef('fileInput')
const reading = ref(false)
const error = ref('')
const camera = ref<'starting' | 'active' | 'failed'>('starting')
const attempt = ref(0)
const secureContext = window.isSecureContext
const cameraAvailable = secureContext && !!navigator.mediaDevices?.getUserMedia
const cameraVisible = computed(
  () => cameraAvailable && visibility.value === 'visible' && !reading.value,
)

/** Closes with the link in a code; another code is answered with an error. */
function accept(text: string) {
  let link: InstanceLink | undefined
  try {
    link = parseInstanceLink(text)?.server
  } catch {
    // The code holds no URL.
  }
  if (link) emit('close', link)
  else error.value = 'instances.invalidQr'
  return !!link
}
function retryCamera() {
  attempt.value++
  error.value = ''
}
// The camera runs for as long as its picture is on screen.
watch(
  video,
  async (element, _previous, onCleanup) => {
    if (!element) return
    let scanner: QrScanner | undefined
    let stopped = false
    const stop = () => {
      stopped = true
      void scanner?.pause(true)
      scanner?.destroy()
    }
    onCleanup(stop)
    camera.value = 'starting'
    try {
      const { default: Scanner } = await import('qr-scanner')
      if (stopped) return
      scanner = new Scanner(
        element,
        ({ data }) => {
          if (!stopped && accept(data)) stop()
        },
        {
          preferredCamera: 'environment',
          maxScansPerSecond: 5,
          calculateScanRegion: (target) => {
            const size = Math.min(target.videoWidth, target.videoHeight)
            return {
              x: (target.videoWidth - size) / 2,
              y: (target.videoHeight - size) / 2,
              width: size,
              height: size,
              downScaledWidth: 640,
              downScaledHeight: 640,
            }
          },
          returnDetailedScanResult: true,
        },
      )
      await scanner.start()
      if (!stopped) camera.value = 'active'
    } catch {
      if (stopped) return
      camera.value = 'failed'
      stop()
    }
  },
  { flush: 'post' },
)

async function readImage(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  reading.value = true
  error.value = ''
  try {
    const { default: Scanner } = await import('qr-scanner')
    const { data } = await Scanner.scanImage(file, { returnDetailedScanResult: true })
    // Once accepted, the dialog leaves as it is, without its camera starting again.
    if (accept(data)) return
  } catch {
    error.value = 'instances.qrNotFound'
  }
  reading.value = false
}
</script>

<template>
  <UModal
    :title="t('instances.scanQr')"
    :ui="{ content: 'instance-qr-dialog [--dialog-width:26.25rem]' }"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <div
          v-if="cameraAvailable"
          class="instance-qr-camera relative aspect-square overflow-hidden rounded-md bg-muted ring ring-default"
        >
          <video
            v-if="cameraVisible"
            :key="attempt"
            ref="video"
            class="block size-full object-cover"
            autoplay
            muted
            playsinline
            :aria-label="t('instances.cameraPreview')"
          />
          <div
            v-if="camera !== 'active' || reading"
            class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-muted text-sm text-muted"
            role="status"
          >
            <UIcon
              :name="camera === 'failed' ? 'i-lucide-camera-off' : 'i-lucide-scan-qr-code'"
              class="size-8"
            />
            <span>
              {{
                reading
                  ? t('instances.readingQr')
                  : camera === 'failed'
                    ? t('instances.cameraUnavailable')
                    : t('common.loading')
              }}
            </span>
          </div>
        </div>
        <UAlert
          v-else
          color="neutral"
          variant="subtle"
          icon="i-lucide-camera-off"
          :title="t(secureContext ? 'instances.cameraUnavailable' : 'instances.cameraHttps')"
        />
        <ErrorAlert :message="error && t(error)" />
      </div>
    </template>
    <template #footer>
      <input
        ref="fileInput"
        class="hidden"
        type="file"
        accept="image/*"
        :aria-label="t('instances.chooseQrImage')"
        @change="readImage"
      />
      <UButton
        v-if="cameraAvailable && camera === 'failed'"
        color="neutral"
        variant="ghost"
        icon="i-lucide-camera"
        :aria-label="t('instances.useCamera')"
        @click="retryCamera"
      >
        {{ t('common.retry') }}
      </UButton>
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-image"
        :loading="reading"
        @click="fileInput?.click()"
      >
        {{ t('instances.chooseQrImage') }}
      </UButton>
    </template>
  </UModal>
</template>
