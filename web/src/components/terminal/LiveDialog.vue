<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue'
import UModal from '../CanvasModal.vue'
import { notify } from '../../composables/notify'
import type { useLiveControl } from '../../composables/terminal/live-control'
import {
  liveAddServer,
  liveAuthorize,
  liveAuthorization,
  liveRemoveServer,
  liveServers,
  liveStreamList,
} from '../../composables/terminal/live'
import {
  defaultLiveServer,
  type LiveServerSummary,
  type LiveStreamSummary,
} from '../../../../shared/live'

// The live dialog of a terminal: pick a server, claim a credential there if Canvas has none, pick
// or name the stream, start; while it streams, the address to copy or open, and the stop. What a
// server itself can set — a title, a visibility — is set there, not repeated here.
const props = defineProps<{ control: ReturnType<typeof useLiveControl> }>()
const { t } = useI18n()
const control = props.control

const servers = ref<LiveServerSummary[]>([])
const serverId = ref('')
const authorized = ref(false)
const connectUrl = ref('')
const streams = ref<LiveStreamSummary[]>([])
const streamId = ref('new')
const searchTerm = ref('')
const searching = ref(false)
const adding = ref(false)
const serverUrl = ref('')
const working = ref(false)

const serverItems = computed(() =>
  servers.value.map((server) => ({
    value: server.id,
    label: server.url.replace(/^https?:\/\//u, ''),
  })),
)
const streamItems = computed(() => [
  { value: 'new', label: t('terminal.live.newStream') },
  ...streams.value.map((stream) => ({
    value: stream.id,
    label: stream.title || stream.url.replace(/^https?:\/\//u, ''),
  })),
])
const ready = computed(() => authorized.value && !control.busy.value)

let poll: ReturnType<typeof setInterval> | undefined
let search: ReturnType<typeof setTimeout> | undefined
function stopPolling() {
  clearInterval(poll)
  poll = undefined
}
onBeforeUnmount(() => {
  stopPolling()
  clearTimeout(search)
})

/** The account's streams whose id or title begins with what was typed, newest first. */
async function loadStreams(server: string, term = '') {
  if (!server) return
  searching.value = true
  try {
    const { streams: list } = await liveStreamList(server, term)
    streams.value = list
  } catch (reason) {
    stopPolling()
    authorized.value = false
    notify.error(reason)
  } finally {
    searching.value = false
  }
}

/** Asks the server whether the credential was claimed yet, until it is. */
async function check(server: string) {
  try {
    if ((await liveAuthorization(server)).state !== 'authorized') return
    stopPolling()
    authorized.value = true
    await loadStreams(server)
  } catch {
    // A server that cannot be asked right now is asked again in a moment.
  }
}

/** Makes the credential Canvas holds for a server visible to its owner, and waits for a claim. */
async function claim(server: string) {
  const { url } = await liveAuthorize(server)
  connectUrl.value = url
  stopPolling()
  void check(server)
  poll = setInterval(() => void check(server), 2000)
}

async function choose(id: string) {
  serverId.value = id
  streams.value = []
  streamId.value = 'new'
  searchTerm.value = ''
  connectUrl.value = ''
  stopPolling()
  authorized.value = !!servers.value.find((server) => server.id === id)?.authorized
  if (!id) return
  if (authorized.value) await loadStreams(id)
  else await claim(id).catch(notify.error)
}

async function refresh() {
  const { servers: list } = await liveServers()
  servers.value = list
  const kept = list.find((server) => server.id === serverId.value)
  await choose((kept ?? list[0])?.id ?? '')
}

watch(
  () => control.dialog.value,
  (open) => {
    if (open) void refresh().catch(notify.error)
    else stopPolling()
  },
  { immediate: true },
)

/** Typing narrows the list on the server, which is where a stream's account lives. */
watch(searchTerm, (term) => {
  clearTimeout(search)
  if (!authorized.value) return
  search = setTimeout(() => void loadStreams(serverId.value, term), 250)
})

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

async function copy() {
  if (!control.state.value) return
  await navigator.clipboard.writeText(control.state.value.url)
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
          @click="copy"
        />
      </div>
      <div v-else class="live-setup">
        <div class="live-field">
          <div class="live-label-row">
            <span class="live-label">{{ t('terminal.live.server') }}</span>
            <span class="live-tools">
              <UButton
                icon="i-lucide-plus"
                color="neutral"
                variant="ghost"
                size="sm"
                :aria-label="t('terminal.live.addServer')"
                @click="adding = !adding"
              />
              <UButton
                v-if="serverId !== defaultLiveServer.id"
                icon="i-lucide-trash-2"
                color="neutral"
                variant="ghost"
                size="sm"
                :aria-label="t('terminal.live.removeServer')"
                :loading="working"
                @click="remove"
              />
            </span>
          </div>
          <USelect
            :model-value="serverId"
            :items="serverItems"
            color="neutral"
            :aria-label="t('terminal.live.server')"
            @update:model-value="(id: string) => void choose(id)"
          />
        </div>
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
        <div v-if="!authorized" class="live-claim">
          <UButton
            v-if="connectUrl"
            :href="connectUrl"
            external
            target="_blank"
            rel="noopener noreferrer"
            icon="i-lucide-external-link"
            color="neutral"
            variant="outline"
            >{{ t('terminal.live.authorize') }}</UButton
          >
          <span class="live-waiting"
            ><UIcon name="i-lucide-loader-circle" class="live-spin" />{{
              t('terminal.live.waiting')
            }}</span
          >
        </div>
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
          />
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
          <UButton color="error" :loading="control.busy.value" @click="control.stop()">{{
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
.live-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: -0.125rem;
}
.live-tools {
  display: flex;
  gap: 0.125rem;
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
  gap: 0.75rem;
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
  width: 0.5rem;
  height: 0.5rem;
  background: var(--ui-success);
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
