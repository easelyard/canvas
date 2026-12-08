<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue'
import UModal from '../CanvasModal.vue'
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
const serverTrigger = ref<{ $el: HTMLElement }>()
const { open: serverMenu, surface: serverSurface } = useCardSurface({
  trigger: computed(() => serverTrigger.value?.$el),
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
      disabled: streaming.value,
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
  /** The start of the stream's id; the new-stream row has none. */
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
    id: stream.id.slice(0, 8),
    live: stream.live,
    ...(stream.live ? { disabled: true } : {}),
  })),
])
const ready = computed(() => phase.value === 'ready' && !control.busy.value)

/** The account's streams whose id or title begins with what was typed, newest first. */
async function loadStreams(term = '') {
  const server = serverId.value
  if (!server) return
  searching.value = true
  try {
    const { streams: list } = await liveStreamList(server, term)
    if (server !== serverId.value) return
    streams.value = list
    streamsFailed.value = false
  } catch (reason) {
    if (server !== serverId.value) return
    // A credential the server no longer accepts is forgotten, and its owner claims another.
    if (liveUnauthorized(reason)) return void reset()
    streamsFailed.value = true
  } finally {
    searching.value = false
  }
}

/** Checks whether the server accepts Canvas's credential: one ask, then its streams or a claim. */
async function check() {
  const server = serverId.value
  if (!server) return
  checking.value = true
  failure.value = ''
  try {
    const { state } = await liveAuthorization(server)
    if (server !== serverId.value) return
    if (state === 'authorized') {
      phase.value = 'ready'
      await loadStreams()
    } else {
      connectUrl.value = (await liveAuthorize(server)).url
      if (server !== serverId.value) return
      phase.value = 'unclaimed'
    }
  } catch (reason) {
    if (server !== serverId.value) return
    failure.value = errorMessage(reason)
    phase.value = 'error'
  } finally {
    checking.value = false
  }
}

/** A new credential for the server, for its owner to claim: what a refused one leaves behind. */
async function reset() {
  if (working.value) return
  working.value = true
  try {
    connectUrl.value = (await liveResetServer(serverId.value)).url
    phase.value = 'unclaimed'
    streams.value = []
    streamId.value = 'new'
    failure.value = ''
    await refresh()
  } catch (reason) {
    notify.error(reason)
  } finally {
    working.value = false
  }
}

async function choose(id: string) {
  serverId.value = id
  preferLiveServer(id)
  streams.value = []
  streamId.value = 'new'
  searchTerm.value = ''
  connectUrl.value = ''
  streamsFailed.value = false
  failure.value = ''
  adding.value = false
  phase.value = 'checking'
  if (id) await check()
}

async function refresh() {
  const { servers: list } = await liveServers()
  servers.value = list
  const kept = list.find((server) => server.id === (serverId.value || preferredLiveServer()))
  await choose((kept ?? list[0])?.id ?? '')
}

// Opening shows the last server again; a stream that ends under the dialog gives way to it.
watch(
  [() => control.dialog.value, () => control.state.value],
  ([open, state]) => {
    if (!open || state) return
    void refresh().catch((reason) => {
      failure.value = errorMessage(reason)
      phase.value = 'error'
    })
  },
  { immediate: true },
)

let search: ReturnType<typeof setTimeout> | undefined
/** Typing narrows the list on the server, which is where a stream's account lives. */
watch(searchTerm, (term) => {
  clearTimeout(search)
  if (phase.value !== 'ready') return
  search = setTimeout(() => void loadStreams(term), 250)
})
onBeforeUnmount(() => clearTimeout(search))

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
      footer: control.state.value ? 'justify-between' : undefined,
    }"
    @update:open="
      (open) => {
        if (!open) control.dialog.value = false
      }
    "
  >
    <template #body>
      <div v-if="control.state.value" class="live-link">
        <span class="live-label">{{ t('terminal.live.link') }}</span>
        <a
          class="live-url"
          :href="control.state.value.url"
          target="_blank"
          rel="noopener noreferrer"
          >{{ control.state.value.url }}</a
        >
        <UButton
          icon="i-lucide-copy"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('terminal.live.copy')"
          @click="copy(control.state.value.url)"
        />
      </div>
      <div v-else class="live-setup">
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
            <span class="min-w-0 flex-1 truncate text-left">{{
              currentServer
                ? currentServer.url.replace(/^https?:\/\//u, '')
                : t('terminal.live.server')
            }}</span>
          </UButton>
        </UDropdownMenu>
        <div v-if="adding" class="live-inline">
          <UInput
            v-model="serverUrl"
            :placeholder="t('terminal.live.serverUrl')"
            class="live-grow"
            @keydown.enter="add"
          />
          <UButton color="neutral" variant="outline" :loading="working" @click="add">{{
            t('terminal.live.add')
          }}</UButton>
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
              >{{ connectUrl }}</a
            >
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
              @click="reset"
            />
          </div>
          <UButton color="neutral" variant="outline" block :loading="checking" @click="check">{{
            t('terminal.live.recheck')
          }}</UButton>
        </div>
        <template v-else-if="phase === 'error'">
          <UAlert
            color="error"
            variant="subtle"
            :title="failure"
            role="alert"
            class="[overflow-wrap:anywhere]"
          />
          <UButton color="neutral" variant="outline" block :loading="checking" @click="check">{{
            t('terminal.live.recheck')
          }}</UButton>
        </template>
        <div v-else class="live-field">
          <span class="live-label">{{ t('terminal.live.stream') }}</span>
          <USelectMenu
            v-model="streamId"
            v-model:search-term="searchTerm"
            :items="streamItems"
            :search-input="{ placeholder: t('terminal.live.search') }"
            :ignore-filter="true"
            :loading="searching"
            value-key="value"
            color="neutral"
            :aria-label="t('terminal.live.stream')"
          >
            <template #item-label="{ item }">
              <span v-if="item.value === 'new'" class="truncate">{{ item.label }}</span>
              <span v-else class="live-stream">
                <span class="live-dot" :class="{ 'is-idle': !item.live }" aria-hidden="true" /><span
                  class="live-stream-id"
                  >{{ item.id }}</span
                ><span class="live-stream-title" :title="item.label">{{ item.label }}</span>
              </span>
            </template>
          </USelectMenu>
          <div v-if="streamsFailed" class="live-stream-failed">
            <span>{{ t('terminal.live.streamFailed') }}</span>
            <UButton color="neutral" variant="link" size="xs" class="p-0" @click="loadStreams()">{{
              t('terminal.live.retry')
            }}</UButton>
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
        >{{ t('terminal.live.start') }}</UButton
      >
      <template v-else>
        <span class="live-status"
          ><span class="live-dot rounded-full" aria-hidden="true" />{{
            t('terminal.live.on')
          }}</span
        >
        <span class="live-actions">
          <UButton
            :href="control.state.value.url"
            external
            target="_blank"
            rel="noopener noreferrer"
            color="neutral"
            variant="outline"
            icon="i-lucide-external-link"
            >{{ t('terminal.live.open') }}</UButton
          >
          <UButton color="error" :loading="control.busy.value" @click="emit('stop')">{{
            t('terminal.live.stop')
          }}</UButton>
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
.live-status {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.live-actions {
  display: flex;
  gap: 0.5rem;
}
.live-dot {
  flex: 0 0 auto;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: var(--ui-success);
}
/* Nothing streams to it: the same dot, without its colour. */
.live-dot.is-idle {
  background: var(--ui-color-neutral-600);
}
.live-stream {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}
.live-stream-id {
  flex: 0 0 auto;
  color: var(--ui-text-muted);
  font-family: var(--font-mono, monospace);
  font-size: var(--text-xs);
}
.live-stream-title {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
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
