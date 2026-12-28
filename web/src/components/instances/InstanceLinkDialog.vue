<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import CanvasModal from '../CanvasModal.vue'
import {
  acceptInstanceLink,
  dismissInstanceLink,
  pendingInstanceLink,
} from '../../composables/instances/instances'

// A shared link names a server this browser has not saved: show its address before adding it.
const { t } = useI18n()
</script>

<template>
  <CanvasModal
    v-if="pendingInstanceLink"
    open
    :title="t('instances.linkTitle')"
    @update:open="
      (value) => {
        if (!value) dismissInstanceLink()
      }
    "
  >
    <template #body>
      <p class="text-sm font-medium break-all">{{ pendingInstanceLink?.server.base }}</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          :label="t('common.cancel')"
          @click="dismissInstanceLink()"
        />
        <UButton :label="t('instances.add')" @click="acceptInstanceLink()" />
      </div>
    </template>
  </CanvasModal>
</template>
