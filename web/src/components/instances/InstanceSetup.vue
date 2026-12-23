<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import { ask } from '../../composables/dialogs'
import { observeInstanceBuild } from '../../composables/instances/instance-builds'
import { useInstanceProbe } from '../../composables/instances/instance-probe'
import {
  activeInstance,
  importInstance,
  instances,
  saveInstance,
} from '../../composables/instances/instances'
import { repointedInstance } from '../../utils/instances/instance-config'
import type { InstanceLink } from '../../utils/instances/instance-url'
import InstanceProbeStatus from './InstanceProbeStatus.vue'
import InstanceQrScanner from './InstanceQrScanner.vue'

// The address of an instance that is not reached yet, typed or scanned.
defineProps<{ message?: string }>()
const emit = defineEmits<{ connect: [] }>()
const { t } = useI18n()
const address = ref(activeInstance.value.base)
/** The scanned link the address is from, until it is edited. */
const scanned = ref<InstanceLink>()
const { base, build, pending, failed, ready, retry } = useInstanceProbe(() => address.value)

async function scan() {
  const link = await ask<InstanceLink>(InstanceQrScanner)
  if (!link) return
  address.value = link.base
  scanned.value = link
  if (failed.value) retry()
}
function connect() {
  const answer = build.value
  if (!answer) return
  const link = scanned.value ?? { base: base.value }
  // Editing the shown address repoints the selected instance; a scanned link adds or selects one.
  const current = scanned.value
    ? undefined
    : repointedInstance(instances.value, activeInstance.value, link.base)
  const instance = current ? saveInstance({ ...current, base: link.base }) : importInstance(link)
  observeInstanceBuild(instance, answer)
  emit('connect')
}
// A scanned link needs no more than its server's answer.
watch([ready, scanned], ([ready, link]) => {
  if (ready && link) connect()
})
</script>

<template>
  <form class="instance-setup mt-4 flex flex-col gap-4" @submit.prevent="connect">
    <UFormField :label="t('instances.address')" name="server">
      <UInput
        v-model="address"
        type="url"
        placeholder="https://canvas.example/"
        autocomplete="url"
        autofocus
        size="lg"
        class="w-full"
        @update:model-value="scanned = undefined"
      />
    </UFormField>
    <p v-if="message && !base" class="instance-setup-message m-0 text-sm text-muted" role="status">
      {{ message }}
    </p>
    <div class="flex min-w-0 items-center gap-3">
      <UButton type="submit" size="lg" :disabled="!ready">{{ t('instances.connect') }}</UButton>
      <InstanceProbeStatus
        class="text-right"
        :pending="pending"
        :failed="failed"
        :build="build"
        @retry="retry"
      />
      <UButton
        color="neutral"
        variant="ghost"
        size="lg"
        square
        icon="i-lucide-scan-qr-code"
        class="instance-scan-button"
        :title="t('instances.scanQr')"
        :aria-label="t('instances.scanQr')"
        @click="scan"
      />
    </div>
  </form>
</template>
