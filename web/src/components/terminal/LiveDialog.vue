<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ErrorAlert from '../ErrorAlert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue'
import UModal from '../CanvasModal.vue'
import LiveStreamRow from './LiveStreamRow.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import { copyText } from '../../composables/clipboard'
import type { useLiveControl } from '../../composables/terminal/live-control'
import { newStream, useLiveStreams } from '../../composables/terminal/live-streams'
import { liveStreamList } from '../../composables/terminal/live'
import { useLiveSetup } from '../../composables/terminal/live-setup'
import { defaultLiveServer, liveStreamShortId } from '../../../../shared/live'

// The live dialog of a terminal: pick a server, claim a credential for Canvas if it has none, pick
// or name the stream, start; while it streams, the address to copy or open, and the stop. What a
// server itself can set, a title or a visibility, is set there, not repeated here.
const props = defineProps<{ control: ReturnType<typeof useLiveControl> }>()
// Stopping a stream is asked in the control's one stop dialog, as every mode is.
const emit = defineEmits<{ stop: [] }>()
const { t } = useI18n()
const control = props.control

const setup = useLiveSetup()
const { servers, server, state, checking, working } = setup
const streams = useLiveStreams(
  () => (state.value.step === 'ready' ? server.value!.id : ''),
  liveStreamList,
  setup.refused,
)
const { streamId, term, searching, failed: streamsFailed } = streams
const adding = ref(false)
const serverUrl = ref('')
const { open: serverMenu, surface: serverSurface } = useCardSurface({
  trigger: useTemplateRef('serverTrigger'),
  items: () => serverItems.value,
})
const serverName = (url: string) => url.replace(/^https?:\/\//u, '')
const serverItems = computed<DropdownMenuItem[][]>(() => [
  servers.value.map(({ id, url }) => ({
    label: serverName(url),
    type: 'checkbox' as const,
    checked: id === server.value?.id,
    onSelect: () => {
      adding.value = false
      setup.choose(id)
    },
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
      disabled: server.value?.streaming || checking.value,
      onSelect: () => void setup.reset(),
    },
    {
      label: t('terminal.live.removeServer'),
      icon: 'i-lucide-trash-2',
      disabled: server.value?.streaming || server.value?.id === defaultLiveServer.id,
      onSelect: () => void setup.remove(),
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
  { value: newStream, label: t('terminal.live.newStream'), id: '', live: false },
  ...streams.streams.value.map((stream) => ({
    value: stream.id,
    label: stream.title || t('terminal.live.untitled'),
    id: liveStreamShortId(stream.id, stream.url),
    live: stream.live,
    disabled: stream.live,
  })),
])
// A search can hide the selected stream without changing the destination.
const chosen = computed<StreamItem | undefined>(
  (previous) =>
    streamItems.value.find((item) => item.value === streamId.value) ??
    (previous?.value === streamId.value ? previous : undefined),
)
const ready = computed(() => state.value.step === 'ready' && !working.value && !control.busy.value)

async function add() {
  if (!(await setup.add(serverUrl.value))) return
  adding.value = false
  serverUrl.value = ''
}

// Opening shows the last server again; a stream that ends under the dialog gives way to it.
watch(
  () => !!control.state.value,
  (live) => {
    if (!live) void setup.load()
  },
  { immediate: true },
)

const start = () =>
  control.start(server.value!.id, streamId.value === newStream ? undefined : streamId.value)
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
          @click="copyText(control.state.value.url)"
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
            :title="server?.url"
          >
            <span class="min-w-0 flex-1 truncate text-left">
              {{ server ? serverName(server.url) : t('terminal.live.server') }}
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

        <div v-if="state.step === 'checking'" class="live-waiting" role="status">
          <UIcon name="i-lucide-loader-circle" class="motion-safe:animate-spin" />
          <span>{{ t('terminal.live.checking') }}</span>
        </div>
        <div v-else-if="state.step === 'unclaimed'" class="live-field">
          <div class="live-claim">
            <a
              class="live-url"
              :href="state.url"
              target="_blank"
              rel="noopener noreferrer"
              :title="state.url"
            >
              {{ state.url }}
            </a>
            <UButton
              icon="i-lucide-copy"
              color="neutral"
              variant="ghost"
              size="sm"
              :aria-label="t('terminal.live.copy')"
              @click="copyText(state.url)"
            />
            <UButton
              :href="state.url"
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
              @click="setup.reset()"
            />
          </div>
          <UButton
            color="neutral"
            variant="outline"
            block
            :loading="checking"
            @click="setup.check()"
          >
            {{ t('terminal.live.recheck') }}
          </UButton>
        </div>
        <template v-else-if="state.step === 'error'">
          <ErrorAlert :message="state.message" />
          <UButton
            color="neutral"
            variant="outline"
            block
            :loading="checking"
            @click="setup.check()"
          >
            {{ t('terminal.live.recheck') }}
          </UButton>
        </template>
        <div v-else class="live-field">
          <span class="live-label">{{ t('terminal.live.stream') }}</span>
          <USelectMenu
            v-model="streamId"
            :search-term="term"
            :items="streamItems"
            :search-input="{ placeholder: t('terminal.live.search') }"
            :ignore-filter="true"
            :reset-search-term-on-blur="!streamsFailed"
            :loading="searching"
            value-key="value"
            color="neutral"
            :aria-label="t('terminal.live.stream')"
            @update:search-term="streams.search"
          >
            <template #item-label="{ item }">
              <span v-if="item.value === newStream" class="truncate">{{ item.label }}</span>
              <LiveStreamRow v-else :id="item.id" :label="item.label" :live="item.live" />
            </template>
            <template #default>
              <LiveStreamRow
                v-if="chosen && chosen.value !== newStream"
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
            <UButton color="neutral" variant="link" size="xs" class="p-0" @click="streams.load()">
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
