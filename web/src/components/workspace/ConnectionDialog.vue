<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCollapsible from '@nuxt/ui/components/Collapsible.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import UForm from '@nuxt/ui/components/Form.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import SegmentedControl from '../SegmentedControl.vue'
import StatusDot from '../StatusDot.vue'
import CliSettingsFields from '../settings/CliSettingsFields.vue'
import { provideSegmentedFit } from '../../composables/settings/segmented-fit'
import { useMobileLayout } from '../../composables/mobile-layout'
import { settingsSeparator } from '../../utils/settings/settings-field'
import { api, apiContext, isCurrentApi, segment, uuid, write } from '../../api/api'
import { notify } from '../../composables/notify'
import { useSubmit } from '../../composables/use-submit'
import { useWorkspaceStore } from '../../stores/workspace'
import { confirmAction } from '../../composables/workspace/dialogs'
import { connectionIdentity } from '../../../../shared/connection-endpoint'
import {
  connectionNameError,
  runtimeDraftError,
  runtimeNameError,
  sessionError,
  socketError,
  type RuntimeDraft,
  type RuntimeDraftProblem,
} from '../../utils/workspace/runtime-draft'
import { runtimeKind, runtimeMeta, runtimeVersion } from '../../utils/workspace/connection-display'
import { runtimeStatus } from '../../utils/workspace/canvas-status'
import type { Connection, ProgramStatus, Runtime } from '../../api/types'

// A Connection identifies the machine; its Runtime entries select the terminal services there.
const props = defineProps<{ connection?: Connection; addRuntimeOnOpen?: boolean }>()
const emit = defineEmits<{ close: [saved: boolean] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const mobile = useMobileLayout()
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
/** One runtime row as the editor holds it, saved or not. */
type RuntimeRow = RuntimeDraft & { key: string; id?: string }
const draftRuntimes = ref<RuntimeRow[]>(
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

// The probe answers per runtime, so its versions and failures land on their own rows; the footer
// keeps one fixed slot that counts the answers and never joins versions into a sentence.
interface ProbeAnswer {
  id: string
  status: string
  serverVersion?: string
}
const PROBE_DELAY_MS = 500
const retries = ref(0)
const probe = ref<{
  pending: boolean
  failed: boolean
  total: number
  answers: Record<string, ProbeAnswer>
}>({ pending: false, failed: false, total: 0, answers: {} })
watch(
  [draftKey, retries],
  (_values, _previous, onCleanup) => {
    probe.value = { pending: false, failed: false, total: 0, answers: {} }
    if (!existing || existing.transport === 'connect' || !unchanged.value) return
    const controller = new AbortController(),
      context = apiContext()
    probe.value = { pending: true, failed: false, total: 0, answers: {} }
    const timer = setTimeout(async () => {
      try {
        const result = await api<{ runtimes: ProbeAnswer[] }>(
          `/api/connections/${segment(existing.id)}/probe`,
          { method: 'POST', signal: controller.signal },
          context,
        )
        if (!isCurrentApi(context)) return
        const answers: Record<string, ProbeAnswer> = {}
        for (const runtime of result.runtimes) answers[runtime.id] = runtime
        probe.value = { pending: false, failed: false, total: result.runtimes.length, answers }
      } catch {
        if (isCurrentApi(context))
          probe.value = { pending: false, failed: true, total: 0, answers: {} }
      }
    }, PROBE_DELAY_MS)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)
const probeStatus = computed(() => {
  if (probe.value.pending) return { text: t('app.checkingConnection'), error: false, retry: false }
  if (probe.value.failed) return { text: t('app.connectionProbeFailed'), error: true, retry: true }
  if (!probe.value.total) return { text: '', error: false, retry: false }
  const answered = Object.values(probe.value.answers).filter(
    (answer) => answer.status === 'online',
  ).length
  if (answered === probe.value.total) return { text: '', error: false, retry: false }
  if (!answered) return { text: t('app.connectionProbeFailed'), error: true, retry: true }
  return {
    text: t('app.connectionProbePartial', { answered, total: probe.value.total }),
    error: false,
    retry: false,
  }
})

// Validation runs on the whole draft before the first request; a refused Save opens the row that
// holds the first problem and puts the cursor on the field.
const attempted = ref(false)
const touched = reactive(new Set<string>())
const shows = (key: string) => attempted.value || touched.has(key)
const touch = (key: string) => touched.add(key)
const connectionNameMessage = computed(() => {
  if (!shows('connectionName')) return undefined
  const message = connectionNameError(draft.name)
  return message ? t(message) : undefined
})
const targetMessage = computed(() =>
  draft.transport === 'ssh' && shows('target') && !draft.target?.trim()
    ? t('app.sshRequired')
    : undefined,
)
function runtimeMessage(runtime: RuntimeRow, field: 'runtimeName' | 'session' | 'socket') {
  if (!shows(`${runtime.key}:${field}`)) return undefined
  if (draft.transport === 'connect' && field !== 'runtimeName') return undefined
  const message =
    field === 'runtimeName'
      ? runtimeNameError(runtime.name)
      : field === 'session'
        ? sessionError(runtime.herdrSession)
        : socketError(runtime.herdrSocket)
  return message ? t(message) : undefined
}
/** Canvas Connect supplies its own session and socket; the hidden fields do not block a save. */
function validationRuntimes(): RuntimeDraft[] {
  return draftRuntimes.value.map(({ name, runtime, herdrSession, herdrSocket }) =>
    draft.transport === 'connect'
      ? { name, runtime }
      : { name, runtime, herdrSession, herdrSocket },
  )
}

/** Just what the editor needs from a UInput: the native input it holds. */
interface InputField {
  inputRef: HTMLInputElement | null
}
const connectionNameInput = ref<InputField>()
const targetInput = ref<InputField>()
const rowElements = new Map<string, HTMLElement>()
const nameInputs = new Map<string, InputField>()
const sessionInputs = new Map<string, InputField>()
const socketInputs = new Map<string, InputField>()
function bindElement(element: unknown, key: string) {
  if (element instanceof HTMLElement) rowElements.set(key, element)
  else rowElements.delete(key)
}
function bindInput(map: Map<string, InputField>, element: unknown, key: string) {
  if (element) map.set(key, element as InputField)
  else map.delete(key)
}
function revealProblem(problem: RuntimeDraftProblem) {
  if (problem.runtime === undefined) {
    const input = problem.field === 'connectionName' ? connectionNameInput : targetInput
    void nextTick(() => {
      input.value?.inputRef?.focus()
      input.value?.inputRef?.scrollIntoView({ block: 'nearest' })
    })
    return
  }
  const runtime = draftRuntimes.value[problem.runtime]
  if (!runtime) return
  expanded.value = runtime.key
  void nextTick(() => {
    rowElements.get(runtime.key)?.scrollIntoView({ block: 'nearest' })
    const inputs =
      problem.field === 'runtimeName'
        ? nameInputs
        : problem.field === 'session'
          ? sessionInputs
          : socketInputs
    inputs.get(runtime.key)?.inputRef?.focus()
  })
}

/** One runtime editor is open at a time; the summary rows stay collapsed until opened. */
const expanded = ref<string>()
const openRuntimeMenu = ref<string>()
function toggleRuntime(key: string) {
  expanded.value = expanded.value === key ? undefined : key
}
const runtimeDefaults = { hc: 'Core', herdr: 'herdr' } as const
function addRuntime() {
  const runtime: RuntimeRow = { key: uuid(), name: runtimeDefaults.hc, runtime: 'hc' }
  draftRuntimes.value.push(runtime)
  expanded.value = runtime.key
  void nextTick(() => {
    const input = nameInputs.get(runtime.key)?.inputRef
    input?.focus()
    input?.select()
  })
}
if (props.addRuntimeOnOpen) addRuntime()
/** A type change renames a row that still carries its kind's default name, and only then. */
function setRuntimeType(runtime: RuntimeRow, value: Runtime['runtime']) {
  if (runtime.runtime === value) return
  if (runtime.name.trim() === runtimeDefaults[runtime.runtime])
    runtime.name = runtimeDefaults[value]
  runtime.runtime = value
}
function runtimeWindows(runtime: RuntimeRow) {
  if (!runtime.id) return 0
  return (
    workspace.resources
      .find((item) => item.id === runtime.id)
      ?.spaces.reduce((count, space) => count + space.windows.length, 0) ?? 0
  )
}
function removeRuntime(runtime: RuntimeRow) {
  draftRuntimes.value = draftRuntimes.value.filter((item) => item.key !== runtime.key)
  if (expanded.value === runtime.key) expanded.value = undefined
}
function requestRemoveRuntime(runtime: RuntimeRow) {
  if (!runtime.id || !runtimeWindows(runtime)) {
    removeRuntime(runtime)
    return
  }
  void confirmAction({
    title: t('app.removeNamed', { name: runtime.name.trim() || t('app.runtimeName') }),
    description: t('app.removeRuntimeDescription'),
    danger: true,
    button: t('app.removeRuntime'),
    submit: async () => removeRuntime(runtime),
  })
}

/** A runtime's own health: the probe while it is current, else the workspace's live listing. */
interface RowHealth {
  state: 'online' | 'failed' | 'offline' | 'connecting'
  status: ProgramStatus | null
  version?: string
  reason?: string
}
function rowHealth(runtime: RuntimeRow): RowHealth | undefined {
  const id = runtime.id
  if (!id) return undefined
  const listing = workspace.resources.find((item) => item.id === id)
  const answer = probe.value.answers[id]
  if (answer)
    return {
      state: answer.status === 'online' ? 'online' : 'offline',
      status: listing ? runtimeStatus(listing).status : null,
      version: answer.serverVersion,
      reason: listing?.error,
    }
  if (!listing) return { state: 'connecting', status: null }
  const status = runtimeStatus(listing)
  return {
    state: status.state,
    status: status.status,
    version: listing.serverVersion,
    reason: status.reason,
  }
}
function healthWord(state: RowHealth['state']) {
  if (state === 'failed') return t('app.connectionFailed')
  if (state === 'offline') return t('app.connectionOffline')
  return t('app.checkingConnection')
}
/** Each summary row's one line of details and its own health, read once per render. */
const runtimeRows = computed(() =>
  draftRuntimes.value.map((runtime) => ({
    runtime,
    meta: runtimeMeta(runtime),
    health: rowHealth(runtime),
    kindIcon: runtime.runtime === 'hc' ? 'i-lucide-terminal-square' : 'i-lucide-panels-top-left',
  })),
)

/** The URL a machine pairs with; the server issues its token. */
function tokenUrl(base: string, token: string) {
  const url = new URL(base)
  url.pathname = url.pathname.replace(/\/+$/u, '')
  url.search = ''
  url.searchParams.set('token', token)
  return url.href
}
function runtimeBody(runtime: RuntimeRow) {
  return {
    name: runtime.name.trim(),
    runtime: runtime.runtime,
    // A Canvas Connect runtime brings its own session and socket; the editor never writes them.
    ...(draft.transport === 'connect'
      ? {}
      : {
          herdrSession: runtime.herdrSession?.trim() || '',
          herdrSocket: runtime.herdrSocket?.trim() || '',
        }),
  }
}
/** Save waits for a valid draft; submit still blocks Enter and stale form states. */
const valid = computed(() => runtimeDraftError(draft, validationRuntimes()) === undefined)

async function submit() {
  if (busy.value) return
  const problem = runtimeDraftError(draft, validationRuntimes())
  if (problem) {
    attempted.value = true
    revealProblem(problem)
    return
  }
  const done = await run(async () => {
    let newPairingUrl = ''
    const { id, ...values } = draft
    const connectionBody = {
      ...values,
      name: draft.name.trim(),
      target: draft.target?.trim() ?? '',
      sshIdentityFile: draft.sshIdentityFile?.trim() ?? '',
      sshKnownHostsFile: draft.sshKnownHostsFile?.trim() ?? '',
    }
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
    // Saved rows first, then the new ones; each id is remembered as soon as it exists, so a retry
    // after a mid-sequence failure resumes instead of creating a second runtime.
    for (const runtime of draftRuntimes.value.filter(
      (item) => item.id && savedRuntimeIds.has(item.id),
    ))
      await write(`/api/runtimes/${segment(runtime.id!)}`, 'PATCH', runtimeBody(runtime))
    for (const runtime of draftRuntimes.value.filter(
      (item) => !(item.id && savedRuntimeIds.has(item.id)),
    )) {
      const created = await api<Runtime>(`/api/connections/${segment(connectionId)}/runtimes`, {
        method: 'POST',
        body: JSON.stringify(runtimeBody(runtime)),
      })
      const index = draftRuntimes.value.findIndex((item) => item.key === runtime.key)
      if (index >= 0)
        draftRuntimes.value[index] = {
          key: runtime.key,
          id: created.id,
          name: created.name,
          runtime: created.runtime,
          herdrSession: created.herdrSession,
          herdrSocket: created.herdrSocket,
        }
      savedRuntimeIds.add(created.id)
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

const transports = computed(() =>
  (
    [
      { label: t('app.local'), value: 'local', icon: 'i-lucide-server' },
      { label: t('app.remoteSsh'), value: 'ssh', icon: 'i-lucide-globe' },
      { label: t('app.canvasConnect'), value: 'connect', icon: 'i-lucide-radio' },
    ] as const
  ).map((item) => ({ ...item, disabled: busy.value })),
)
const runtimeTypes = computed(() =>
  (
    [
      { value: 'hc', label: runtimeKind('hc') },
      { value: 'herdr', label: runtimeKind('herdr') },
    ] as const
  ).map((item) => ({ ...item, disabled: busy.value })),
)
const fieldUi = { label: 'text-xs', error: 'mt-0.5 text-xs' }
const runtimeMenu = (runtime: RuntimeRow) => [
  [
    {
      label: t('app.removeRuntimeAction'),
      icon: 'i-lucide-trash',
      color: 'error' as const,
      disabled: busy.value,
      onSelect: () => requestRemoveRuntime(runtime),
    },
  ],
]
provideSegmentedFit()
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
          <UFormField
            :label="t('app.connectionName')"
            required
            :error="!!connectionNameMessage"
            :ui="fieldUi"
          >
            <UInput
              ref="connectionNameInput"
              v-model="draft.name"
              name="connectionName"
              :placeholder="t('app.connectionNamePlaceholder')"
              maxlength="100"
              class="w-full"
              @blur="touch('connectionName')"
            />
            <template #error>
              <span role="alert">{{ connectionNameMessage }}</span>
            </template>
          </UFormField>
          <SegmentedControl
            v-model="draft.transport"
            :items="transports"
            :label="t('app.connections')"
            class="w-full"
          />
          <UFormField
            v-if="draft.transport === 'ssh'"
            :label="t('app.sshAddress')"
            required
            :error="!!targetMessage"
            :ui="fieldUi"
          >
            <UInput
              ref="targetInput"
              v-model="draft.target"
              name="target"
              placeholder="ssh://user@hostname:22"
              maxlength="500"
              class="w-full"
              @blur="touch('target')"
            />
            <template #error>
              <span role="alert">{{ targetMessage }}</span>
            </template>
          </UFormField>
          <UCollapsible
            v-if="draft.transport === 'ssh'"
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
                <UFormField :label="t('app.sshIdentity')" :hint="t('app.optional')" :ui="fieldUi">
                  <UInput
                    v-model="draft.sshIdentityFile"
                    name="sshIdentityFile"
                    placeholder="/path/to/id_ed25519"
                    class="w-full"
                  />
                </UFormField>
                <UFormField :label="t('app.sshKnownHosts')" :hint="t('app.optional')" :ui="fieldUi">
                  <UInput
                    v-model="draft.sshKnownHostsFile"
                    name="sshKnownHostsFile"
                    placeholder="/path/to/known_hosts"
                    class="w-full"
                  />
                </UFormField>
              </div>
            </template>
          </UCollapsible>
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

          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <strong class="min-w-0 flex-1 text-sm font-medium">{{ t('app.runtimes') }}</strong>
              <UButton
                icon="i-lucide-plus"
                color="neutral"
                variant="ghost"
                size="sm"
                :class="mobile ? 'min-h-[44px] min-w-[44px] justify-center' : undefined"
                :disabled="busy"
                :title="t('app.addRuntime')"
                :aria-label="t('app.addRuntime')"
                @click="addRuntime"
              />
            </div>
            <div
              v-for="{ runtime, meta, health, kindIcon } in runtimeRows"
              :key="runtime.key"
              :ref="(element) => bindElement(element, runtime.key)"
              class="runtime-draft flex flex-col gap-2"
            >
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-2 text-left"
                  :aria-expanded="expanded === runtime.key"
                  :aria-controls="expanded === runtime.key ? `runtime-${runtime.key}` : undefined"
                  @click="toggleRuntime(runtime.key)"
                >
                  <UIcon
                    name="i-lucide-chevron-right"
                    class="size-[16px] shrink-0 text-dimmed transition-transform motion-reduce:transition-none"
                    :class="{ 'rotate-90': expanded === runtime.key }"
                  />
                  <UIcon :name="kindIcon" class="size-[16px] shrink-0 text-dimmed" />
                  <span class="flex min-w-0 flex-col">
                    <span
                      class="truncate text-sm font-medium"
                      :class="{ 'text-muted': !runtime.name.trim() }"
                    >
                      {{ runtime.name.trim() || t('app.runtimeName') }}
                    </span>
                    <span class="truncate text-2xs text-dimmed" :title="meta">{{ meta }}</span>
                  </span>
                </button>
                <template v-if="health">
                  <span
                    v-if="health.state === 'online'"
                    class="shrink-0 font-mono text-2xs text-dimmed"
                    :title="health.version?.trim() ? undefined : t('app.connectionVersionMissing')"
                  >
                    {{ runtimeVersion(health.version) }}
                  </span>
                  <span
                    v-else
                    class="shrink-0 text-2xs"
                    :class="
                      health.state === 'failed'
                        ? 'text-error'
                        : health.state === 'offline'
                          ? 'text-muted'
                          : 'text-dimmed'
                    "
                    :title="health.reason || healthWord(health.state)"
                  >
                    {{ healthWord(health.state) }}
                  </span>
                  <StatusDot
                    v-if="health.state === 'online'"
                    :status="health.status ?? 'unknown'"
                    decorative
                  />
                  <UIcon
                    v-else-if="health.state === 'failed'"
                    name="i-lucide-circle-alert"
                    class="size-[10px] shrink-0 text-error"
                  />
                  <UIcon
                    v-else-if="health.state === 'offline'"
                    name="i-lucide-circle-dashed"
                    class="size-[10px] shrink-0 text-dimmed"
                  />
                  <UIcon
                    v-else
                    name="i-lucide-loader-circle"
                    class="size-[12px] shrink-0 text-dimmed motion-safe:animate-spin"
                  />
                </template>
                <UDropdownMenu
                  :open="openRuntimeMenu === runtime.key"
                  :items="runtimeMenu(runtime)"
                  :modal="false"
                  :content="{ side: 'bottom', align: 'end', sideOffset: 4 }"
                  :ui="{ content: 'min-w-[180px]' }"
                  @update:open="(open) => (openRuntimeMenu = open ? runtime.key : undefined)"
                >
                  <UButton
                    icon="i-lucide-ellipsis"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :class="mobile ? 'min-h-[44px] min-w-[44px] justify-center' : undefined"
                    :active="openRuntimeMenu === runtime.key"
                    :disabled="busy"
                    :title="t('app.runtimeActions')"
                    :aria-label="t('app.runtimeActions')"
                  />
                </UDropdownMenu>
              </div>
              <div
                v-if="expanded === runtime.key"
                :id="`runtime-${runtime.key}`"
                class="runtime-well flex flex-col"
              >
                <UFormField :label="t('app.runtimeType')" :ui="fieldUi">
                  <SegmentedControl
                    :model-value="runtime.runtime"
                    :items="runtimeTypes"
                    :label="t('app.runtimeType')"
                    class="w-full"
                    @update:model-value="
                      (value) => setRuntimeType(runtime, value as Runtime['runtime'])
                    "
                  />
                </UFormField>
                <UFormField
                  :label="t('app.runtimeName')"
                  required
                  :error="!!runtimeMessage(runtime, 'runtimeName')"
                  :ui="fieldUi"
                >
                  <UInput
                    :ref="(element) => bindInput(nameInputs, element, runtime.key)"
                    v-model="runtime.name"
                    name="runtimeName"
                    maxlength="100"
                    class="w-full"
                    @blur="touch(`${runtime.key}:runtimeName`)"
                  />
                  <template #error>
                    <span role="alert">{{ runtimeMessage(runtime, 'runtimeName') }}</span>
                  </template>
                </UFormField>
                <div v-if="draft.transport !== 'connect'" class="runtime-fields">
                  <UFormField
                    :label="t('app.session')"
                    :error="!!runtimeMessage(runtime, 'session')"
                    :ui="fieldUi"
                  >
                    <UInput
                      :ref="(element) => bindInput(sessionInputs, element, runtime.key)"
                      v-model="runtime.herdrSession"
                      name="herdrSession"
                      maxlength="64"
                      class="w-full"
                      @blur="touch(`${runtime.key}:session`)"
                    />
                    <template #error>
                      <span role="alert">{{ runtimeMessage(runtime, 'session') }}</span>
                    </template>
                  </UFormField>
                  <UFormField
                    :label="t('app.socketPath')"
                    :error="!!runtimeMessage(runtime, 'socket')"
                    :ui="fieldUi"
                  >
                    <UInput
                      :ref="(element) => bindInput(socketInputs, element, runtime.key)"
                      v-model="runtime.herdrSocket"
                      name="herdrSocket"
                      maxlength="1000"
                      :placeholder="
                        runtime.runtime === 'hc' ? '/path/to/core.sock' : '/path/to/herdr.sock'
                      "
                      class="w-full"
                      @blur="touch(`${runtime.key}:socket`)"
                    />
                    <template #error>
                      <span role="alert">{{ runtimeMessage(runtime, 'socket') }}</span>
                    </template>
                  </UFormField>
                </div>
              </div>
            </div>
          </div>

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
        :class="probeStatus.error ? 'text-error' : 'text-muted'"
        role="status"
      >
        <UIcon
          v-if="probe.pending"
          name="i-lucide-loader-circle"
          class="size-3.5 shrink-0 motion-safe:animate-spin"
        />
        <span class="truncate">{{ probeStatus.text }}</span>
        <UButton
          v-if="probeStatus.retry"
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
        v-if="!pairingUrl"
        type="submit"
        :form="formId"
        :loading="busy"
        :disabled="busy || !valid"
      >
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>

<style scoped>
.runtime-well {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
.runtime-fields {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
}
</style>
