<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCollapsible from '@nuxt/ui/components/Collapsible.vue'
import UForm from '@nuxt/ui/components/Form.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import CliSettingsFields from '../settings/CliSettingsFields.vue'
import { provideSegmentedFit } from '../../composables/settings/segmented-fit'
import { settingsSeparator } from '../../utils/settings/settings-field'
import { api, apiContext, isCurrentApi, segment, uuid, write } from '../../api/api'
import { errorMessage, notify } from '../../composables/notify'
import { useSubmit } from '../../composables/use-submit'
import { sourceConnection, useWorkspaceStore } from '../../stores/workspace'
import type { Runtime, Connection } from '../../api/types'

// A Connection identifies the machine. Runtime entries select the native terminal services there.
const props = defineProps<{ connection?: Connection }>()
const emit = defineEmits<{ close: [saved: boolean] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const formId = useId()
const pairingUrl = ref('')
const draft = reactive<Connection>({
  id: '',
  name: '',
  transport: 'local',
  target: '',
  sshIdentityFile: '',
  sshKnownHostsFile: '',
  ...props.connection,
  cli: { ...props.connection?.cli },
})
type RuntimeDraft = Pick<Runtime, 'id' | 'name' | 'runtime'> &
  Partial<Pick<Runtime, 'herdrSession' | 'herdrSocket'>>
const savedRuntimeIds = new Set(
  props.connection
    ? workspace.runtimes
        .filter((runtime) => runtime.connectionId === props.connection!.id)
        .map((runtime) => runtime.id)
    : [],
)
const draftRuntimes = ref<RuntimeDraft[]>(
  props.connection
    ? workspace.runtimes
        .filter((runtime) => runtime.connectionId === props.connection!.id)
        .map(({ id, name, runtime, herdrSession, herdrSocket }) => ({
          id,
          name,
          runtime,
          herdrSession,
          herdrSocket,
        }))
    : [],
)
const runtimeProbeConfig = (runtimes: readonly RuntimeDraft[]) =>
  runtimes.map(({ runtime, herdrSession, herdrSocket }) => ({
    runtime,
    herdrSession: herdrSession || '',
    herdrSocket: herdrSocket || '',
  }))
const initialProbeKey = props.connection
  ? JSON.stringify({
      connection: sourceConnection(props.connection),
      runtimes: runtimeProbeConfig(draftRuntimes.value),
    })
  : ''
const { busy, error, run } = useSubmit()

const PROBE_DELAY_MS = 500
const probe = ref<{ key: string; pending: boolean; version?: string; error?: string }>({
  key: '',
  pending: false,
})
const retries = ref(0)
const probeKey = computed(() =>
  JSON.stringify({
    connection: sourceConnection(draft),
    runtimes: runtimeProbeConfig(draftRuntimes.value),
  }),
)
/** An existing connection whose address was not edited needs no new check. */
const unchanged = computed(() => !!props.connection && initialProbeKey === probeKey.value)
const ready = computed(
  () =>
    draft.transport === 'connect' ||
    !draftRuntimes.value.length ||
    unchanged.value ||
    (probe.value.key === probeKey.value && !!probe.value.version),
)
watch(
  [probeKey, retries, unchanged],
  ([key], _previous, onCleanup) => {
    probe.value = { key: '', pending: false }
    if (unchanged.value) {
      probe.value = { key, pending: false }
      return
    }
    if (draft.transport === 'connect') {
      probe.value = { key, pending: false }
      return
    }
    if ((draft.transport === 'ssh' && !draft.target?.trim()) || !draftRuntimes.value.length) return
    const controller = new AbortController(),
      context = apiContext()
    probe.value = { key: '', pending: true }
    const timer = setTimeout(async () => {
      const current = () => !controller.signal.aborted && isCurrentApi(context)
      try {
        for (const runtime of draftRuntimes.value) {
          const runtimeConfig = runtimeProbeConfig([runtime])[0]!
          await api<{ status: string }>(
            '/api/connections/probe',
            {
              method: 'POST',
              body: JSON.stringify({ ...sourceConnection(draft), ...runtimeConfig }),
              signal: controller.signal,
            },
            context,
          )
          if (!current()) return
        }
        probe.value = { key, pending: false }
      } catch (reason) {
        if (current()) probe.value = { key: '', pending: false, error: errorMessage(reason) }
      }
    }, PROBE_DELAY_MS)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)
async function submit() {
  if (!ready.value || !draft.name.trim()) return
  const saved = await run(async () => {
    let newPairingUrl = ''
    const { id, ...connectionBody } = {
      ...draft,
      name: draft.name.trim(),
      target: draft.target?.trim(),
    }
    if (connectionBody.transport === 'ssh' && !connectionBody.target)
      throw new Error(t('app.sshRequired'))
    let connectionId = id
    if (connectionId) {
      await write(`/api/connections/${segment(connectionId)}`, 'PATCH', {
        id: connectionId,
        ...connectionBody,
      })
    } else {
      const context = apiContext()
      const created = await api<Connection & { token?: string }>(
        '/api/connections',
        {
          method: 'POST',
          body: JSON.stringify(connectionBody),
        },
        context,
      )
      connectionId = created.id
      draft.id = connectionId
      if (created.transport === 'connect' && created.token) {
        const url = new URL(context.base)
        url.pathname = url.pathname.replace(/\/+$/u, '')
        url.search = ''
        url.searchParams.set('token', created.token)
        newPairingUrl = url.href
      }
    }
    for (let index = 0; index < draftRuntimes.value.length; index++) {
      const runtime = draftRuntimes.value[index]!
      const { id: runtimeId, ...runtimeBody } = {
        ...runtime,
        name: runtime.name.trim(),
        herdrSession: runtime.herdrSession?.trim() || '',
        herdrSocket: runtime.herdrSocket?.trim() || '',
      }
      if (savedRuntimeIds.has(runtimeId)) {
        await write(`/api/runtimes/${segment(runtimeId)}`, 'PATCH', runtimeBody)
      } else {
        const created = await api<Runtime>(`/api/connections/${segment(connectionId)}/runtimes`, {
          method: 'POST',
          body: JSON.stringify(runtimeBody),
        })
        draftRuntimes.value[index] = {
          id: created.id,
          name: created.name,
          runtime: created.runtime,
          herdrSession: created.herdrSession,
          herdrSocket: created.herdrSocket,
        }
        savedRuntimeIds.add(created.id)
      }
    }
    const remainingIds = new Set(draftRuntimes.value.map((runtime) => runtime.id))
    for (const runtimeId of savedRuntimeIds)
      if (!remainingIds.has(runtimeId)) {
        await write(`/api/runtimes/${segment(runtimeId)}`, 'DELETE')
        savedRuntimeIds.delete(runtimeId)
      }
    await workspace.reload()
    pairingUrl.value = newPairingUrl
  })
  if (!saved) return
  notify.success(t('app.connectionSaved'))
  if (!pairingUrl.value) emit('close', true)
}
async function copyPairingUrl() {
  try {
    await navigator.clipboard.writeText(pairingUrl.value)
    notify.brief(t('app.pairingUrlCopied'))
  } catch (reason) {
    notify.error(reason)
  }
}
const runtimeOptions = [
  { label: 'herdr-core', value: 'hc' },
  { label: 'herdr', value: 'herdr' },
]
function addRuntime(kind: Runtime['runtime'] = 'hc') {
  draftRuntimes.value.push({ id: uuid(), name: kind === 'hc' ? 'Core' : 'herdr', runtime: kind })
}
function removeRuntime(id: string) {
  draftRuntimes.value = draftRuntimes.value.filter((runtime) => runtime.id !== id)
}
const transports = computed(() => [
  { label: t('app.local'), value: 'local', icon: 'i-lucide-server', disabled: busy.value },
  { label: t('app.remoteSsh'), value: 'ssh', icon: 'i-lucide-globe', disabled: busy.value },
  { label: t('app.canvasConnect'), value: 'connect', icon: 'i-lucide-radio', disabled: busy.value },
])
provideSegmentedFit()
const probeText = computed(() =>
  probe.value.pending
    ? t('app.checkingConnection')
    : probe.value.error
      ? t('app.connectionProbeFailed')
      : probe.value.version || '',
)
</script>

<template>
  <UModal
    :title="t(draft.id ? 'app.editConnection' : 'app.addConnection')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'connection-modal [--dialog-width:30rem]' }"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <UForm :id="formId" :disabled="busy" class="flex flex-col gap-4" @submit="submit">
          <UFormField :label="t('app.connectionName')" required>
            <UInput
              v-model="draft.name"
              name="sourceName"
              :placeholder="t('app.connectionNamePlaceholder')"
              class="w-full"
            />
          </UFormField>
          <UTabs
            v-model="draft.transport"
            :items="transports"
            :content="false"
            color="neutral"
            variant="pill"
            class="w-full"
          />
          <UFormField v-if="draft.transport === 'ssh'" :label="t('app.sshAddress')" required>
            <UInput
              v-model="draft.target"
              name="target"
              placeholder="ssh://user@hostname:22"
              class="w-full"
            />
          </UFormField>
          <UAlert
            v-if="pairingUrl"
            color="primary"
            variant="subtle"
            :title="t('app.connectionPairing')"
            role="status"
          >
            <template #description>
              <p class="mb-2">{{ t('app.connectionPairingDescription') }}</p>
              <div class="flex min-w-0 gap-2">
                <UInput :model-value="pairingUrl" readonly class="min-w-0 flex-1" />
                <UButton
                  type="button"
                  icon="i-lucide-copy"
                  color="neutral"
                  variant="outline"
                  :aria-label="t('app.copyPairingUrl')"
                  :title="t('app.copyPairingUrl')"
                  @click="copyPairingUrl"
                />
              </div>
            </template>
          </UAlert>
          <div class="flex items-center gap-2">
            <strong class="min-w-0 flex-1 text-sm font-medium">{{ t('app.runtimes') }}</strong>
            <UButton
              icon="i-lucide-plus"
              color="neutral"
              variant="ghost"
              size="sm"
              :title="t('app.addRuntime')"
              :aria-label="t('app.addRuntime')"
              @click="addRuntime()"
            />
            <UButton
              icon="i-lucide-app-window"
              color="neutral"
              variant="ghost"
              size="sm"
              :title="t('app.addHerdrRuntime')"
              :aria-label="t('app.addHerdrRuntime')"
              @click="addRuntime('herdr')"
            />
          </div>
          <div v-for="runtime in draftRuntimes" :key="runtime.id" class="flex items-start gap-2">
            <USelect v-model="runtime.runtime" :items="runtimeOptions" class="w-32 shrink-0" />
            <div class="grid min-w-0 flex-1 gap-2">
              <UInput v-model="runtime.name" :placeholder="t('app.runtimeName')" class="w-full" />
              <template v-if="draft.transport !== 'connect'">
                <UInput
                  v-model="runtime.herdrSession"
                  :placeholder="t('app.session')"
                  class="w-full"
                />
                <UInput
                  v-model="runtime.herdrSocket"
                  :placeholder="
                    runtime.runtime === 'hc' ? '/path/to/core.sock' : '/path/to/herdr.sock'
                  "
                  class="w-full"
                />
              </template>
            </div>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="sm"
              :title="t('app.removeRuntime')"
              :aria-label="t('app.removeRuntime')"
              @click="removeRuntime(runtime.id)"
            />
          </div>
          <UCollapsible :unmount-on-hide="false" :disabled="busy" class="flex flex-col gap-4">
            <UButton
              type="button"
              color="neutral"
              variant="ghost"
              trailing-icon="i-lucide-chevron-down"
              class="group self-start"
              :ui="{
                trailingIcon:
                  'group-data-[state=open]:rotate-180 transition-transform duration-200 motion-reduce:transition-none',
              }"
            >
              {{ t('app.advanced') }}
            </UButton>
            <template #content>
              <div class="flex flex-col gap-4">
                <template v-if="draft.transport === 'ssh'">
                  <UFormField :label="t('app.sshIdentity')" :hint="t('app.optional')">
                    <UInput
                      v-model="draft.sshIdentityFile"
                      name="sshIdentityFile"
                      placeholder="/path/to/id_ed25519"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField :label="t('app.sshKnownHosts')" :hint="t('app.optional')">
                    <UInput
                      v-model="draft.sshKnownHostsFile"
                      name="sshKnownHostsFile"
                      placeholder="/path/to/known_hosts"
                      class="w-full"
                    />
                  </UFormField>
                </template>
              </div>
            </template>
          </UCollapsible>
          <template v-if="workspace.settings?.cli">
            <USeparator :label="t('settings.cli')" :ui="settingsSeparator" />
            <div class="grid gap-3">
              <CliSettingsFields v-model="draft.cli!" :defaults="workspace.settings.cli" />
            </div>
          </template>
          <UAlert
            v-if="error"
            color="error"
            variant="subtle"
            :title="error"
            role="alert"
            class="[overflow-wrap:anywhere]"
          />
        </UForm>
      </div>
    </template>
    <template #footer>
      <div
        class="connection-probe-status flex min-w-0 flex-1 items-center gap-1.5 text-xs"
        :class="probe.error ? 'text-error' : 'text-muted'"
        role="status"
      >
        <UIcon
          v-if="probe.pending"
          name="i-lucide-loader-circle"
          class="size-3.5 shrink-0 motion-safe:animate-spin"
        />
        <span class="truncate" :title="probe.error || probe.version">{{ probeText }}</span>
        <UButton
          v-if="probe.error"
          type="button"
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :disabled="busy"
          :aria-label="t('common.retry')"
          :title="t('common.retry')"
          @click="retries++"
        />
      </div>
      <UButton
        color="neutral"
        variant="outline"
        :disabled="busy"
        @click="emit('close', !!pairingUrl)"
      >
        {{ t(pairingUrl ? 'app.pairingDone' : 'common.cancel') }}
      </UButton>
      <UButton
        type="submit"
        :form="formId"
        :loading="busy"
        :disabled="!ready || !draft.name.trim()"
      >
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>
