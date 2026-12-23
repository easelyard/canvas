<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import { buildLabel } from '../../../../shared/build-info'
import { ask } from '../../composables/dialogs'
import { instanceBuild, observeInstanceBuild } from '../../composables/instances/instance-builds'
import { useInstanceProbe } from '../../composables/instances/instance-probe'
import {
  importInstance,
  instances,
  saveInstance,
  type CanvasInstance,
} from '../../composables/instances/instances'
import { useSubmit } from '../../composables/submit'
import { useSessionStore } from '../../stores/session'
import type { InstanceLink } from '../../utils/instances/instance-url'
import UModal from '../CanvasModal.vue'
import ErrorAlert from '../ErrorAlert.vue'
import InstanceProbeStatus from './InstanceProbeStatus.vue'
import InstanceQrScanner from './InstanceQrScanner.vue'

// Add an instance, typed or scanned, or edit the one given. Saving also switches to it.
const props = defineProps<{ instance?: CanvasInstance }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const session = useSessionStore()
const formId = useId()
const name = ref(props.instance?.name ?? '')
const address = ref(props.instance?.base ?? '')
/** The scanned link the fields show, until one of them is edited. */
const scanned = ref<InstanceLink>()
const { base, build, pending, failed, ready, retry } = useInstanceProbe(
  () => address.value,
  props.instance?.base,
)
const { busy, error, run } = useSubmit()
/** The build last seen of the instance being edited, while its address is unchanged. */
const lastBuild = computed(() =>
  props.instance?.base === base.value ? instanceBuild(props.instance) : undefined,
)
const canSubmit = computed(() => !!name.value.trim() && ready.value)

function edited() {
  scanned.value = undefined
  error.value = ''
}
async function scan() {
  edited()
  const link = await ask<InstanceLink>(InstanceQrScanner)
  if (!link) return
  name.value = instances.value.find((item) => item.base === link.base)?.name || link.name
  address.value = link.base
  scanned.value = link
  if (failed.value) retry()
}
const submit = () =>
  run(async () => {
    if (!(await session.canLeave())) return
    const link = scanned.value
    const answer = build.value
    const instance = link
      ? importInstance(link)
      : saveInstance({ id: props.instance?.id, name: name.value, base: base.value })
    if (answer) observeInstanceBuild(instance, answer)
    // The link may name the instance selected already, which nothing else would try again.
    if (link && !session.authenticated) session.connect()
    emit('close')
  })
// A scanned link needs no more than its server's answer.
watch([canSubmit, scanned], ([ready, link]) => {
  if (ready && link) void submit()
})
</script>

<template>
  <UModal
    :title="t(instance ? 'instances.edit' : 'instances.add')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'instance-dialog [--dialog-width:26.25rem]' }"
  >
    <template #body>
      <form :id="formId" class="flex flex-col gap-4" @submit.prevent="submit">
        <UFormField :label="t('instances.name')" name="name" required>
          <UInput
            v-model="name"
            autofocus
            maxlength="80"
            class="w-full"
            :disabled="busy"
            @update:model-value="edited"
          />
        </UFormField>
        <UFormField :label="t('instances.address')" name="address" required>
          <UInput
            v-model="address"
            type="url"
            placeholder="https://canvas.example/"
            autocomplete="url"
            class="w-full"
            :readonly="instance?.builtin"
            :disabled="busy"
            @update:model-value="edited"
          />
        </UFormField>
        <dl
          v-if="lastBuild"
          class="instance-build-detail m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs text-muted"
        >
          <dt>{{ t('instances.serverVersion') }}</dt>
          <dd class="m-0 text-default [overflow-wrap:anywhere]">
            <span>{{ buildLabel(lastBuild.build) }}</span>
            <span v-if="!lastBuild.fresh" class="ms-1.5 text-muted">
              {{ t('instances.lastSeen') }}
            </span>
          </dd>
          <template v-if="lastBuild.build.revision">
            <dt>{{ t('instances.revision') }}</dt>
            <dd class="instance-revision m-0 font-mono text-default [overflow-wrap:anywhere]">
              {{ lastBuild.build.revision }}
            </dd>
          </template>
        </dl>
        <ErrorAlert :message="error && t(error)" />
      </form>
    </template>
    <template #footer>
      <InstanceProbeStatus
        :pending="pending"
        :failed="failed"
        :build="build ?? lastBuild?.build"
        @retry="retry"
      />
      <UButton
        v-if="!instance"
        color="neutral"
        variant="ghost"
        square
        icon="i-lucide-scan-qr-code"
        class="instance-add-scan"
        :disabled="busy"
        :title="t('instances.scanQr')"
        :aria-label="t('instances.scanQr')"
        @click="scan"
      />
      <UButton type="submit" :form="formId" :loading="busy" :disabled="!canSubmit">
        {{ t(instance ? 'common.save' : 'instances.connect') }}
      </UButton>
    </template>
  </UModal>
</template>
