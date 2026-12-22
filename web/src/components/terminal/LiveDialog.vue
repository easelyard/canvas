<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue'
import UModal from '../CanvasModal.vue'
import LiveStreamRow from './LiveStreamRow.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import { errorMessage, notify } from '../../composables/notify'
import type { useLiveControl } from '../../composables/terminal/live-control'
import {
  liveAddServer,
  liveAuthorize,
  liveAuthorization,
  liveRemoveServer,
  liveResetServer,
  liveServers,
  liveStreamList,
  liveUnauthorized,
  preferLiveServer,
  preferredLiveServer,
} from '../../composables/terminal/live'
import {
  defaultLiveServer,
  liveStreamShortId,
  type LiveServerSummary,
  type LiveStreamSummary,
} from '../../../../shared/live'

// The live dialog of a terminal: pick a server, check whether Canvas may stream there, claim a
// credential if it may not, pick or name the stream, start; while it streams, the address to copy
// or open, and the stop. Every check is one request its owner asks for again, and a reset makes a
// new credential for them to claim: nothing polls, here or on the server. What a server itself
// can set — a title, a visibility — is set there, not repeated here.
const props = defineProps<{ control: ReturnType<typeof useLiveControl> }>()
// Stopping a stream is asked in the control's one stop dialog, as every mode is.
const emit = defineEmits<{ stop: [] }>()
const { t } = useI18n()
const control = props.control

/** What the setup shows. */
type Phase = 'checking' | 'unclaimed' | 'ready' | 'error'
const servers = ref<LiveServerSummary[]>([])
const serverId = ref('')
const phase = ref<Phase>('checking')
const failure = ref('')
const connectUrl = ref('')
const streams = ref<LiveStreamSummary[]>([])
const streamId = ref('new')
const searchTerm = ref('')
const searching = ref(false)
const streamsFailed = ref(false)
const adding = ref(false)
const { open: serverMenu, surface: serverSurface } = useCardSurface({
  trigger: useTemplateRef('serverTrigger'),
  items: () => serverItems.value,
})
const serverUrl = ref('')
/** A request that changes the server's credential or list is running. */
const working = ref(false)
const checking = ref(false)

const currentServer = computed(() => servers.value.find((server) => server.id === serverId.value))
const streaming = computed(() => !!currentServer.value?.streaming)
const serverItems = computed<DropdownMenuItem[][]>(() => [
  servers.value.map((server) => ({
    label: server.url.replace(/^https?:\/\//u, ''),
    type: 'checkbox' as const,
    checked: server.id === serverId.value,
    onSelect: () => void choose(server.id),
  })),
  [
    {
      label: t('terminal.live.addServer'),
      icon: 'i-lucide-plus',
      onSelect: () => (adding.value = true),
    },
    {
      label: t('terminal.live.resetKey'),
      icon: 'i-lucide-rotate-ccw',
      disabled: streaming.value || checking.value,
      onSelect: () => void reset(),
    },
    {
      label: t('terminal.live.removeServer'),
      icon: 'i-lucide-trash-2',
      disabled: streaming.value || serverId.value === defaultLiveServer.id,
      onSelect: () => void remove(),
    },
  ],
])
// A stream shows what its id names it by and whether it is streaming, as an agent shows its state:
// a dot, the start of the id, and the title. One already streaming is no destination — the server
// starts nothing into it — so it is shown, and not offered.
interface StreamItem {
  value: string
  label: string
  /** The stream's public id, as the server's own pages show it; the new-stream row has none. */
  id: string
  /** Whether someone streams to it now; the new-stream row is no stream. */
  live: boolean
  disabled?: boolean
}
const streamItems = computed<StreamItem[]>(() => [
  { value: 'new', label: t('terminal.live.newStream'), id: '', live: false },
  ...streams.value.map((stream) => ({
    value: stream.id,
    label: stream.title || t('terminal.live.untitled'),
    id: liveStreamShortId(stream.id, stream.url),
    live: stream.live,
    ...(stream.live ? { disabled: true } : {}),
  })),
])
// A search can hide the selected stream without changing the destination.
const chosen = computed<StreamItem | undefined>(
  (previous) =>
    streamItems.value.find((item) => item.value === streamId.value) ??
    (previous?.value === streamId.value ? previous : undefined),
)
const ready = computed(() => phase.value === 'ready' && !working.value && !control.busy.value)

// Only edits wait. A server becoming ready and retries load the current query immediately.
const retry = ref(0)
const searchServer = computed(() => (phase.value === 'ready' ? serverId.value : ''))
watch([searchServer, searchTerm, retry], ([server, term], [previous, lastTerm], cleanup) => {
  streamsFailed.value = false
  searching.value = !!server
  if (!server) return

  const request = new AbortController()
  const { signal } = request
  async function load() {
    try {
      const result = await liveStreamList(server, term, signal)
      if (!signal.aborted) streams.value = result.streams
    } catch (reason) {
      if (signal.aborted) return
      streams.value = []
      if (liveUnauthorized(reason)) return void reset()
      streamsFailed.value = true
    } finally {
      if (!signal.aborted) searching.value = false
    }
  }
  const timer = server === previous && term !== lastTerm ? setTimeout(load, 250) : undefined
  if (!timer) void load()
  cleanup(() => {
    clearTimeout(timer)
    request.abort()
  })
})

/** Checks whether the server accepts Canvas's credential: one ask, then its streams or a claim. */
async function check() {
  const server = serverId.value
  if (!server) return
  checking.value = true
  failure.value = ''
  try {
    const { state } = await liveAuthorization(server)
    if (server !== serverId.value) return
    if (state === 'authorized') phase.value = 'ready'
    else {
      const { url } = await liveAuthorize(server)
      if (server !== serverId.value) return
      connectUrl.value = url
      phase.value = 'unclaimed'
    }
  } catch (reason) {
    if (server !== serverId.value) return
    failure.value = errorMessage(reason)
    phase.value = 'error'
  } finally {
    if (server === serverId.value) checking.value = false
  }
}

/** A new credential for the server, for its owner to claim: what a refused one leaves behind. */
async function reset() {
  if (working.value) return
  working.value = true
  serverMenu.value = false
  try {
    const server = serverId.value
    const { url } = await liveResetServer(server)
    await choose(server, url)
  } catch (reason) {
    notify.error(reason)
  } finally {
    working.value = false
  }
}

async function choose(id: string, claimUrl = '') {
  serverId.value = id
  preferLiveServer(id)
  streams.value = []
  streamId.value = 'new'
  searchTerm.value = ''
  connectUrl.value = claimUrl
  failure.value = ''
  adding.value = false
  phase.value = claimUrl ? 'unclaimed' : 'checking'
  if (id && !claimUrl) await check()
}

async function refresh() {
  const { servers: list } = await liveServers()
  servers.value = list
  const kept = list.find((server) => server.id === (serverId.value || preferredLiveServer()))
  await choose((kept ?? list[0])?.id ?? '')
}

// Opening shows the last server again; a stream that ends under the dialog gives way to it.
watch(
  () => !!control.state.value,
  (live) => {
    phase.value = 'checking'
    if (live) return
    void refresh().catch((reason) => {
      failure.value = errorMessage(reason)
      phase.value = 'error'
    })
  },
  { immediate: true },
)

async function add() {
  working.value = true
  try {
    const { server } = await liveAddServer(serverUrl.value)
    if (!servers.value.some((known) => known.id === server.id)) servers.value.push(server)
    adding.value = false
    serverUrl.value = ''
    await choose(server.id)
  } catch (reason) {
    notify.error(reason)
  } finally {
    working.value = false
  }
}

async function remove() {
  working.value = true
  try {
    await liveRemoveServer(serverId.value)
    await refresh()
  } catch (reason) {
    notify.error(reason)
  } finally {
    working.value = false
  }
}

async function start() {
  try {
    await control.start(serverId.value, streamId.value === 'new' ? undefined : streamId.value)
  } catch {
    // The reason was said where the start was made.
  }
}

async function copy(value: string) {
  await navigator.clipboard.writeText(value)
  notify.brief(t('terminal.live.copied'))
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('terminal.live.title')"
    :ui="{
      content: 'terminal-live-dialog [--dialog-width:27rem]',
      footer: control.state.value ? 'justify-end' : undefined,
    }"
    @update:open="
      (open) => {
        if (!open) control.dialog.value = false
      }
    "
  >
    <template #body>
      <div v-if="control.state.value" class="live-link">
        <a
          class="live-url"
          :href="control.state.value.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ control.state.value.url }}
        </a>
        <UButton
          icon="i-lucide-copy"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('terminal.live.copy')"
          @click="copy(control.state.value.url)"
        />
      </div>
      <div v-else class="live-setup" :inert="working || undefined">
        <UDropdownMenu v-bind="serverSurface" :items="serverItems">
          <UButton
            ref="serverTrigger"
            color="neutral"
            variant="outline"
            block
            icon="i-lucide-server"
            trailing-icon="i-lucide-chevron-down"
            class="live-server"
            :active="serverMenu"
            :title="currentServer?.url"
          >
            <span class="min-w-0 flex-1 truncate text-left">
              {{
                currentServer
                  ? currentServer.url.replace(/^https?:\/\//u, '')
                  : t('terminal.live.server')
              }}
            </span>
          </UButton>
        </UDropdownMenu>
        <div v-if="adding" class="live-inline">
          <UInput
            v-model="serverUrl"
            :placeholder="t('terminal.live.serverUrl')"
            class="live-grow"
            @keydown.enter="add"
          />
          <UButton color="neutral" variant="outline" :loading="working" @click="add">
            {{ t('terminal.live.add') }}
          </UButton>
        </div>

        <div v-if="phase === 'checking'" class="live-waiting" role="status">
          <UIcon name="i-lucide-loader-circle" class="live-spin" />
          <span>{{ t('terminal.live.checking') }}</span>
        </div>
        <div v-else-if="phase === 'unclaimed'" class="live-field">
          <div class="live-claim">
            <a
              class="live-url"
              :href="connectUrl"
              target="_blank"
              rel="noopener noreferrer"
              :title="connectUrl"
            >
              {{ connectUrl }}
            </a>
            <UButton
              icon="i-lucide-copy"
              color="neutral"
              variant="ghost"
              size="sm"
              :aria-label="t('terminal.live.copy')"
              @click="copy(connectUrl)"
            />
            <UButton
              :href="connectUrl"
              external
              target="_blank"
              rel="noopener noreferrer"
              icon="i-lucide-external-link"
              color="neutral"
              variant="ghost"
              size="sm"
              :aria-label="t('terminal.live.open')"
              :title="t('terminal.live.open')"
            />
            <UButton
              icon="i-lucide-rotate-ccw"
              color="neutral"
              variant="ghost"
              size="sm"
              :aria-label="t('terminal.live.resetKey')"
              :title="t('terminal.live.resetKey')"
              :loading="working"
              :disabled="checking"
              @click="reset"
            />
          </div>
          <UButton color="neutral" variant="outline" block :loading="checking" @click="check">
            {{ t('terminal.live.recheck') }}
          </UButton>
        </div>
        <template v-else-if="phase === 'error'">
          <UAlert
            color="error"
            variant="subtle"
            :title="failure"
            role="alert"
            class="[overflow-wrap:anywhere]"
          />
          <UButton color="neutral" variant="outline" block :loading="checking" @click="check">
            {{ t('terminal.live.recheck') }}
          </UButton>
        </template>
        <div v-else class="live-field">
          <span class="live-label">{{ t('terminal.live.stream') }}</span>
          <USelectMenu
            v-model="streamId"
            v-model:search-term="searchTerm"
            :items="streamItems"
            :search-input="{ placeholder: t('terminal.live.search') }"
            :ignore-filter="true"
            :reset-search-term-on-blur="!streamsFailed"
            :loading="searching"
            value-key="value"
            color="neutral"
            :aria-label="t('terminal.live.stream')"
          >
            <template #item-label="{ item }">
              <span v-if="item.value === 'new'" class="truncate">{{ item.label }}</span>
              <LiveStreamRow v-else :id="item.id" :label="item.label" :live="item.live" />
            </template>
            <template #default>
              <LiveStreamRow
                v-if="chosen && chosen.value !== 'new'"
                :id="chosen.id"
                :label="chosen.label"
                :live="chosen.live"
              />
              <span v-else class="truncate">
                {{ t('terminal.live.newStream') }}
              </span>
            </template>
          </USelectMenu>
          <div v-if="streamsFailed" class="live-stream-failed">
            <span>{{ t('terminal.live.streamFailed') }}</span>
            <UButton color="neutral" variant="link" size="xs" class="p-0" @click="retry++">
              {{ t('terminal.live.retry') }}
            </UButton>
          </div>
        </div>
      </div>
    </template>
    <template #footer>
      <UButton
        v-if="!control.state.value"
        :disabled="!ready"
        :loading="control.busy.value"
        @click="start"
      >
        {{ t('terminal.live.start') }}
      </UButton>
      <template v-else>
        <span class="live-actions">
          <UButton
            :href="control.state.value.url"
            external
            target="_blank"
            rel="noopener noreferrer"
            color="neutral"
            variant="outline"
            icon="i-lucide-external-link"
          >
            {{ t('terminal.live.open') }}
          </UButton>
          <UButton color="error" :loading="control.busy.value" @click="emit('stop')">
            {{ t('terminal.live.stop') }}
          </UButton>
        </span>
      </template>
    </template>
  </UModal>
</template>

<style scoped>
.live-setup {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}
.live-link {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}
.live-field {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}
.live-label {
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.live-inline {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.live-grow {
  flex: 1;
  min-width: 0;
}
.live-claim {
  display: flex;
  align-items: center;
  gap: 0.125rem;
}
.live-waiting {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.live-spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.live-stream-failed {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.live-actions {
  display: flex;
  gap: 0.5rem;
}
.live-url {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ui-text);
  font-family: var(--font-mono, monospace);
  font-size: var(--text-sm);
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
