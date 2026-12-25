<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UCollapsible from '@nuxt/ui/components/Collapsible.vue'
import UForm from '@nuxt/ui/components/Form.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import type { Connection } from '../../api/types'
import { useConnectionDraft } from '../../composables/connections/connection-draft'
import { useConnectionProbe } from '../../composables/connections/connection-probe'
import { confirmRuntimeRemoval } from '../../composables/connections/dialogs'
import { notify } from '../../composables/notify'
import { provideSegmentedFit } from '../../composables/settings/segmented-fit'
import { useSubmit } from '../../composables/submit'
import { useWorkspaceStore } from '../../stores/workspace'
import { connectionProblems, type RuntimeDraft } from '../../utils/connections/connection-draft'
import { settingsSeparator } from '../../utils/settings/settings-field'
import UModal from '../CanvasModal.vue'
import ErrorAlert from '../ErrorAlert.vue'
import SegmentedControl from '../SegmentedControl.vue'
import CliSettingsFields from '../settings/CliSettingsFields.vue'
import DraftField from './DraftField.vue'
import PairingDialog from './PairingDialog.vue'
import RuntimeFields from './RuntimeFields.vue'

// A connection is a machine; its runtimes are the terminal services on it. Once saved, a machine
// that has to pair is shown its link.
const {
  connection: initialConnection,
  runtimeId,
  newRuntime,
} = defineProps<{
  connection?: Connection
  newRuntime?: boolean
  runtimeId?: string
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const formId = useId()
const { connection, runtimes, addRuntime, valid, sameEndpoints, save } =
  useConnectionDraft(initialConnection)
const { health, status, retry } = useConnectionProbe(initialConnection, () => sameEndpoints.value)
const { busy, error, run } = useSubmit()
provideSegmentedFit()
const problems = computed(() => connectionProblems(connection))
const transports = computed(() =>
  (
    [
      { label: t('app.local'), value: 'local', icon: 'i-lucide-server' },
      { label: t('app.remoteSsh'), value: 'ssh', icon: 'i-lucide-globe' },
      { label: t('app.canvasConnect'), value: 'connect', icon: 'i-lucide-radio' },
    ] as const
  )
    .filter((item) => item.value === connection.transport || workspace.transportAllowed(item.value))
    .map((item) => ({
      ...item,
      disabled: busy.value || !workspace.transportAllowed(item.value),
    })),
)

/** The runtime whose name is edited first. */
const focused = ref(runtimeId)
function add() {
  focused.value = addRuntime()
}
if (newRuntime) add()
function remove(runtime: RuntimeDraft) {
  const drop = () => {
    runtimes.value = runtimes.value.filter(({ key }) => key !== runtime.key)
  }
  const listing = workspace.topology.find(({ id }) => id === runtime.id)
  if (!listing?.spaces.some((space) => space.terminals.length)) return drop()
  void confirmRuntimeRemoval(runtime.name.trim() || t('app.runtimeName'), drop)
}
const pairingUrl = ref('')
async function submit() {
  const saved = await run(async () => {
    pairingUrl.value = await save()
  })
  if (!saved) return
  notify.success(t('app.connectionSaved'))
  if (!pairingUrl.value) emit('close')
}
</script>

<template>
  <PairingDialog v-if="pairingUrl" :url="pairingUrl" @close="emit('close')" />
  <UModal
    v-else
    :title="t(initialConnection ? 'app.editConnection' : 'app.addConnection')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'connection-modal [--dialog-width:30rem]' }"
  >
    <template #body>
      <UForm :id="formId" :disabled="busy" class="flex flex-col gap-4" @submit="submit">
        <DraftField :label="t('app.connectionName')" :problem="problems.name" required>
          <UInput
            v-model="connection.name"
            name="connectionName"
            :placeholder="t('app.connectionNamePlaceholder')"
            maxlength="100"
            class="w-full"
          />
        </DraftField>
        <SegmentedControl
          v-model="connection.transport"
          :items="transports"
          :label="t('app.connections')"
          class="w-full"
        />
        <p v-if="!workspace.transportAllowed(connection.transport)" class="text-xs text-muted">
          {{ t('app.transportDisabled') }}
        </p>
        <DraftField
          v-if="connection.transport === 'ssh'"
          :label="t('app.sshAddress')"
          :problem="problems.target"
          required
        >
          <UInput
            v-model="connection.target"
            name="target"
            placeholder="ssh://user@hostname:22"
            maxlength="500"
            class="w-full"
          />
        </DraftField>
        <UCollapsible
          v-if="connection.transport === 'ssh'"
          :unmount-on-hide="false"
          :disabled="busy"
          class="flex flex-col gap-4"
        >
          <UButton
            type="button"
            color="neutral"
            variant="ghost"
            trailing-icon="i-lucide-chevron-down"
            class="group self-start"
            :disabled="busy"
            :ui="{
              trailingIcon:
                'group-data-[state=open]:rotate-180 transition-transform motion-reduce:transition-none',
            }"
          >
            {{ t('app.advanced') }}
          </UButton>
          <template #content>
            <div class="flex flex-col gap-4">
              <UFormField :label="t('app.sshIdentity')" :hint="t('app.optional')">
                <UInput
                  v-model="connection.sshIdentityFile"
                  name="sshIdentityFile"
                  placeholder="/path/to/id_ed25519"
                  class="w-full"
                />
              </UFormField>
              <UFormField :label="t('app.sshKnownHosts')" :hint="t('app.optional')">
                <UInput
                  v-model="connection.sshKnownHostsFile"
                  name="sshKnownHostsFile"
                  placeholder="/path/to/known_hosts"
                  class="w-full"
                />
              </UFormField>
            </div>
          </template>
        </UCollapsible>

        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <strong class="min-w-0 flex-1 text-sm font-medium">{{ t('app.runtimes') }}</strong>
            <UButton
              v-if="runtimes.length"
              icon="i-lucide-plus"
              color="neutral"
              variant="ghost"
              size="sm"
              :disabled="busy"
              :title="t('app.addRuntime')"
              :aria-label="t('app.addRuntime')"
              @click="add"
            />
          </div>
          <UButton
            v-if="!runtimes.length"
            block
            icon="i-lucide-plus"
            color="neutral"
            variant="ghost"
            class="min-h-12 border border-dashed border-accented text-muted"
            :disabled="busy"
            @click="add"
          >
            {{ t('app.addRuntime') }}
          </UButton>
          <RuntimeFields
            v-for="(runtime, index) in runtimes"
            :key="runtime.key"
            v-model="runtimes[index]!"
            :health="runtime.key === runtime.id ? health(runtime.id) : undefined"
            :autofocus="runtime.key === focused"
            :disabled="busy"
            @remove="remove(runtime)"
          />
        </div>

        <template v-if="workspace.settings?.cli">
          <USeparator :label="t('settings.cli')" :ui="settingsSeparator" />
          <div class="grid gap-3">
            <CliSettingsFields v-model="connection.cli" :defaults="workspace.settings.cli" />
          </div>
        </template>
        <ErrorAlert :message="error" />
      </UForm>
    </template>
    <template #footer>
      <div
        class="connection-probe-status flex min-w-0 flex-1 items-center gap-1.5 text-xs"
        :class="status?.failed ? 'text-error' : 'text-muted'"
        role="status"
      >
        <UIcon
          v-if="status?.pending"
          name="i-lucide-loader-circle"
          class="size-3.5 shrink-0 motion-safe:animate-spin"
        />
        <span class="truncate">{{ status?.text }}</span>
        <UButton
          v-if="status?.retry"
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :disabled="busy"
          :aria-label="t('common.retry')"
          :title="t('common.retry')"
          @click="retry"
        />
      </div>
      <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton type="submit" :form="formId" :loading="busy" :disabled="!valid">
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>
