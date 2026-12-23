<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast, type Toast } from '@nuxt/ui/composables/useToast'
import {
  updateAvailable,
  updateBuild,
  updateDismissed,
  pwaBusy,
  pwaFailure,
  applyPwaUpdate,
} from '../plugins/pwa'
import { toastAction } from '../composables/notify'
import { updateToast } from '../composables/toast-guard'
import { frontendBuild } from '../utils/build-info'
import { buildLabel } from '../../../shared/build-info'
const { t, locale } = useI18n(),
  toast = useToast()
let shown = false
watch(
  [updateAvailable, updateBuild, updateDismissed, pwaBusy, pwaFailure, locale],
  () => {
    if (!updateAvailable.value || updateDismissed.value) {
      if (shown) toast.remove(updateToast)
      shown = false
      return
    }
    const from = buildLabel(frontendBuild),
      to = updateBuild.value && buildLabel(updateBuild.value)
    const notice = {
      title: t(pwaFailure.value ? 'settings.pwaFailed' : 'settings.updateReady'),
      description: to && to !== from ? `${from} → ${to}` : undefined,
      color: 'neutral',
      duration: Infinity,
      // It waits for a decision, so it has no time to count down.
      progress: false,
      type: 'background',
      class: 'pwa-update-prompt',
      actions: [
        {
          ...toastAction,
          label: t('settings.updateApp'),
          loading: pwaBusy.value,
          closeOnClick: false,
          onClick: applyPwaUpdate,
        },
      ],
    } satisfies Partial<Toast>
    if (shown) {
      toast.update(updateToast, notice)
      return
    }
    shown = true
    toast.add({
      ...notice,
      id: updateToast,
      'onUpdate:open': (open) => {
        if (!open && shown) updateDismissed.value = true
      },
    })
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (shown) toast.remove(updateToast)
})
</script>
<template><span hidden /></template>
