<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UCollapsible from '@nuxt/ui/components/Collapsible.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { Connection, ProgramStatus, Runtime, RuntimeSnapshot } from '../../api/types'
import { editConnection, removeRuntime } from '../../composables/connections/dialogs'
import { copyIdItem } from '../../composables/copy-id'
import { useTreeActions } from '../../composables/workspace/tree-actions'
import { useWorkspaceStore } from '../../stores/workspace'
import { connectionAddress, runtimeKind } from '../../utils/connections/connection-display'
import { statusLabel } from '../../utils/status'
import { needsAttention } from '../../utils/workspace/canvas-status'
import { canStartRuntime, isReachable, runtimeStatus } from '../../utils/workspace/runtime-status'
import FeatureFailure from '../feature/FeatureFailure.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import StatusDot from '../StatusDot.vue'
import WindowActionsMenu from '../workspace/WindowActionsMenu.vue'
import WindowTitle from '../workspace/WindowTitle.vue'

// One runtime of a connection: what it answers, and its spaces and windows once opened.
const { connection, runtime } = defineProps<{
  connection: Connection
  runtime: Runtime
  listing?: RuntimeSnapshot
}>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()
const workspace = useWorkspaceStore()
const tree = useTreeActions()
const menuOpen = ref(false)
const menu = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: t('app.editRuntimeAction'),
      icon: 'i-lucide-pencil',
      onSelect: () => editConnection(connection, { runtimeId: runtime.id }),
    },
    copyIdItem(runtime.id),
  ],
  [
    {
      label: t('app.removeRuntimeAction'),
      icon: 'i-lucide-trash',
      color: 'error',
      onSelect: () => removeRuntime(runtime),
    },
  ],
])
/** A quieted window reads as not reported here too; its own card keeps the real details. */
const shownStatus = (status: ProgramStatus, terminalId: string) =>
  workspace.muted(terminalId) ? 'unknown' : status
</script>

<template>
  <UCollapsible v-model:open="open" class="runtime-card rounded-md border border-default">
    <div class="runtime-row flex items-center gap-1 p-1">
      <UButton
        class="runtime-expand min-w-0 flex-1 justify-start text-left"
        color="neutral"
        variant="ghost"
        :icon="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
        :aria-expanded="open"
      >
        <span class="flex min-w-0 flex-col">
          <span class="truncate">{{ runtime.name }}</span>
          <span class="flex min-w-0 gap-2 text-xs font-normal text-muted">
            <span class="runtime-address truncate">
              {{ connectionAddress(connection) }}
            </span>
            <span
              v-if="listing?.serverVersion"
              class="runtime-version min-w-0 truncate"
              :title="`${runtimeKind(runtime.runtime)} ${listing.serverVersion}`"
            >
              {{ runtimeKind(runtime.runtime) }} {{ listing.serverVersion }}
            </span>
          </span>
        </span>
      </UButton>
      <UDropdownMenu
        v-model:open="menuOpen"
        :items="menu"
        :modal="false"
        :content="{ side: 'bottom', align: 'end' }"
      >
        <UButton
          class="runtime-actions"
          :active="menuOpen"
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="xs"
          :title="t('app.runtimeActions')"
          :aria-label="t('app.runtimeActions')"
          @click.stop
        />
      </UDropdownMenu>
    </div>
    <template #content>
      <div class="flex flex-col gap-2 border-t border-default p-2">
        <FeatureSkeleton v-if="!listing && !workspace.loadFailure" variant="row" :rows="1" raised />
        <FeatureFailure
          v-else-if="!listing"
          compact
          :message="t('app.loadFailed')"
          @retry="workspace.refreshRuntime(runtime.id)"
        />
        <p
          v-else-if="runtimeStatus(listing) === 'disconnected'"
          class="runtime-error text-xs text-muted"
        >
          {{ t('app.connectionDisconnected') }}
        </p>
        <div
          v-else-if="runtimeStatus(listing) === 'starting' || workspace.startingRuntime(runtime.id)"
          class="runtime-starting flex items-center gap-1.5 text-xs text-muted"
        >
          <UIcon name="i-lucide-loader-circle" class="size-3.5 shrink-0 motion-safe:animate-spin" />
          <span>{{ t('app.startingRuntime') }}</span>
        </div>
        <div v-else-if="canStartRuntime(listing)" class="runtime-offline flex flex-col gap-2">
          <p class="runtime-error text-xs text-muted">
            {{ t('app.runtimeOffline') }}
          </p>
          <p v-if="listing.error" class="text-xs text-dimmed wrap-anywhere">
            {{ listing.error }}
          </p>
          <UButton
            class="runtime-start self-start"
            icon="i-lucide-play"
            color="neutral"
            variant="soft"
            size="xs"
            :loading="workspace.startingRuntime(runtime.id)"
            :label="t('app.startRuntime')"
            @click="workspace.startRuntime(runtime.id)"
          />
        </div>
        <p v-else-if="listing.error" class="runtime-error text-xs text-error wrap-anywhere">
          {{ listing.error }}
        </p>
        <p v-else-if="!isReachable(listing)" class="runtime-error text-xs text-muted">
          {{ t('app.runtimeOffline') }}
        </p>
        <section v-for="space in listing?.spaces || []" :key="space.id" class="space-row">
          <header class="flex items-center gap-1">
            <UIcon name="i-lucide-layers" class="size-3.5 flex-none text-muted" />
            <strong class="min-w-0 flex-1 truncate text-sm font-medium">
              {{ space.name }}
            </strong>
            <UButton
              icon="i-lucide-square-plus"
              color="neutral"
              variant="ghost"
              size="xs"
              :title="t('app.newWindow')"
              :aria-label="t('app.newWindow')"
              :disabled="!isReachable(listing)"
              @click="tree.newWindow(runtime.id, space.id)"
            />
            <UButton
              icon="i-lucide-pencil"
              color="neutral"
              variant="ghost"
              size="xs"
              :title="t('app.renameSpace')"
              :aria-label="t('app.renameSpace')"
              :disabled="!isReachable(listing)"
              @click="tree.renameSpace(runtime.id, space.id)"
            />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              :title="t('app.closeSpace')"
              :aria-label="t('app.closeSpace')"
              :disabled="!isReachable(listing)"
              @click="tree.closeSpace(runtime.id, space.id)"
            />
          </header>
          <div
            v-for="window in space.terminals"
            :key="window.id"
            class="window-row flex items-center gap-2 ps-5"
          >
            <StatusDot
              class="flex-none"
              :status="shownStatus(window.status, window.id)"
              :pulse="
                workspace.freshStatuses &&
                isReachable(listing) &&
                needsAttention(shownStatus(window.status, window.id))
              "
              :title="statusLabel(shownStatus(window.status, window.id))"
            />
            <WindowTitle :window="window" class="min-w-0 flex-1 text-sm" />
            <WindowActionsMenu :window="{ terminalId: window.id }" />
          </div>
        </section>
        <UButton
          class="runtime-new-space self-start"
          icon="i-lucide-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          :disabled="!isReachable(listing)"
          @click="tree.newSpace(runtime.id)"
        >
          {{ t('app.newSpace') }}
        </UButton>
      </div>
    </template>
  </UCollapsible>
</template>
