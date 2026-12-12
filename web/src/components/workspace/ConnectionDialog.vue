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
import { useWorkspaceStore } from '../../stores/workspace'
import { connectionIdentity } from '../../../../shared/connection-endpoint'
import type { Runtime, Connection } from '../../api/types'

// A Connection identifies the machine; its Runtime entries select the terminal services there.
const props = defineProps<{ connection?: Connection }>()
const emit = defineEmits<{ close: [saved: boolean] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const formId = useId()
const pairingUrl = ref('')
const existing = props.connection
const draft = reactive<Connection>({
  id: '',
  name: '',
  transport: 'local',
  target: '',
  sshIdentityFile: '',
  sshKnownHostsFile: '',
  ...existing,
  cli: { ...existing?.cli },
})
type RuntimeDraft = { key: string } & Partial<
  Pick<Runtime, 'id' | 'herdrSession' | 'herdrSocket'>
> &
  Pick<Runtime, 'name' | 'runtime'>
const draftRuntimes = ref<RuntimeDraft[]>(
  existing
    ? workspace.runtimes
        .filter((runtime) => runtime.connectionId === existing.id)
        .map(({ id, name, runtime, herdrSession, herdrSocket }) => ({
          key: id,
          id,
          name,
          runtime,
          herdrSession,
          herdrSocket,
        }))
    : [],
)
const savedRuntimeIds = new Set(
  draftRuntimes.value.flatMap((runtime) => (runtime.id ? [runtime.id] : [])),
)
const runtimeProbeConfig = (runtimes: readonly RuntimeDraft[]) =>
  runtimes.map(({ runtime, herdrSession, herdrSocket }) => ({
    runtime,
    herdrSession: herdrSession || '',
    herdrSocket: herdrSocket || '',
  }))
const savedKey = existing
  ? JSON.stringify({
      connection: connectionIdentity(existing),
      runtimes: runtimeProbeConfig(draftRuntimes.value),
    })
  : ''
const draftKey = computed(() =>
  JSON.stringify({
    connection: connectionIdentity(draft),
    runtimes: runtimeProbeConfig(draftRuntimes.value),
  }),
)
/** An existing connection whose form was not edited can report what its runtimes answer. */
const unchanged = computed(() => !!existing && draftKey.value === savedKey)
const { busy, error, run } = useSubmit()

const PROBE_DELAY_MS = 500
const probe = ref<{ pending: boolean; versions: string[]; error?: string }>({
  pending: false,
  versions: [],
})
const retries = ref(0)
watch(
  [draftKey, retries],
  (_values, _previous, onCleanup) => {
    probe.value = { pending: false, versions: [] }
    if (!existing || existing.transport === 'connect' || !unchanged.value) return
    const controller = new AbortController(),
      context = apiContext()
    probe.value = { pending: true, versions: [] }
    const timer = setTimeout(async () => {
      try {
        const result = await api<{
          runtimes: { id: string; status: string; serverVersion?: string }[]
        }>(
          `/api/connections/${segment(existing.id)}/probe`,
          { method: 'POST', signal: controller.signal },
          context,
        )
        if (!isCurrentApi(context)) return
        const versions = result.runtimes.flatMap((runtime) => {
          if (runtime.status !== 'online' || !runtime.serverVersion) return []
          const name =
            draftRuntimes.value.find((item) => item.id === runtime.id)?.name || runtime.id
          return [`${name} ${runtime.serverVersion}`]
        })
        probe.value = {
          pending: false,
          versions,
          ...(versions.length === result.runtimes.length
            ? {}
            : { error: t('app.connectionProbeFailed') }),
        }
      } catch (reason) {
        if (isCurrentApi(context))
          probe.value = { pending: false, versions: [], error: errorMessage(reason) }
      }
    }, PROBE_DELAY_MS)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)
const ready = computed(
  () => !!draft.name.trim() && (draft.transport !== 'ssh' || !!draft.target?.trim()),
)
/** The URL a machine pairs with; the server issues its token. */
function tokenUrl(base: string, token: string) {
  const url = new URL(base)
  url.pathname = url.pathname.replace(/\/+$/u, '')
  url.search = ''
  url.searchParams.set('token', token)
  return url.href
}
async function submit() {
  if (!ready.value || busy.value) return
  const done = await run(async () => {
    let newPairingUrl = ''
    const { id, ...connectionBody } = {
      ...draft,
      name: draft.name.trim(),
      target: draft.target?.trim(),
    }
    if (connectionBody.transport === 'ssh' && !connectionBody.target)
      throw new Error(t('app.sshRequired'))
    const context = apiContext()
    let connectionId = id
    if (connectionId) {
      const updated = await api<Connection & { token?: string }>(
        `/api/connections/${segment(connectionId)}`,
        { method: 'PATCH', body: JSON.stringify({ id: connectionId, ...connectionBody }) },
        context,
      )
      if (updated.transport === 'connect' && updated.token)
        newPairingUrl = tokenUrl(context.base, updated.token)
    } else {
      const created = await api<Connection & { token?: string }>(
        '/api/connections',
        { method: 'POST', body: JSON.stringify(connectionBody) },
        context,
      )
      connectionId = created.id
      draft.id = connectionId
      if (created.transport === 'connect' && created.token)
        newPairingUrl = tokenUrl(context.base, created.token)
    }
    for (let index = 0; index < draftRuntimes.value.length; index++) {
      const runtime = draftRuntimes.value[index]!
      const {
        key,
        id: runtimeId,
        ...runtimeBody
      } = {
        ...runtime,
        name: runtime.name.trim(),
        herdrSession: runtime.herdrSession?.trim() || '',
        herdrSocket: runtime.herdrSocket?.trim() || '',
      }
      if (runtimeId && savedRuntimeIds.has(runtimeId)) {
        await write(`/api/runtimes/${segment(runtimeId)}`, 'PATCH', runtimeBody)
      } else {
        const created = await api<Runtime>(`/api/connections/${segment(connectionId)}/runtimes`, {
          method: 'POST',
          body: JSON.stringify(runtimeBody),
        })
        draftRuntimes.value[index] = {
          key,
          id: created.id,
          name: created.name,
          runtime: created.runtime,
          herdrSession: created.herdrSession,
          herdrSocket: created.herdrSocket,
        }
        savedRuntimeIds.add(created.id)
      }
    }
    const remainingIds = new Set(
      draftRuntimes.value.flatMap((runtime) => (runtime.id ? [runtime.id] : [])),
    )
    for (const runtimeId of savedRuntimeIds)
      if (!remainingIds.has(runtimeId)) {
        await write(`/api/runtimes/${segment(runtimeId)}`, 'DELETE')
        savedRuntimeIds.delete(runtimeId)
      }
    await workspace.reload()
    pairingUrl.value = newPairingUrl
  })
  if (!done) return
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
  draftRuntimes.value.push({ key: uuid(), name: kind === 'hc' ? 'Core' : 'herdr', runtime: kind })
}
function removeRuntime(key: string) {
  draftRuntimes.value = draftRuntimes.value.filter((runtime) => runtime.key !== key)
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
      : probe.value.versions.join(' · '),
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
              name="connectionName"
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
          <div v-for="runtime in draftRuntimes" :key="runtime.key" class="flex items-start gap-2">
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
              @click="removeRuntime(runtime.key)"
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
        <span class="truncate" :title="probe.error || probe.versions.join(' · ')">
          {{ probeText }}
        </span>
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
      <UButton type="submit" :form="formId" :loading="busy" :disabled="!ready">
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>
