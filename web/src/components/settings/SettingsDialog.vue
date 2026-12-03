<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import USlider from '@nuxt/ui/components/Slider.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import FeaturesDialog from './FeaturesDialog.vue'
import SettingsGroupDialog from './SettingsGroupDialog.vue'
import AssetVersionLimit from './AssetVersionLimit.vue'
import RecordingLimits from './RecordingLimits.vue'
import AutomationSettings from './AutomationSettings.vue'
import CliSettingsFields from './CliSettingsFields.vue'
import { api } from '../../api/api'
import { notify } from '../../composables/notify'
import { useViewStore } from '../../stores/view'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import SegmentedControl from '../SegmentedControl.vue'
import ZoomStepper from '../ZoomStepper.vue'
import { settingsField, settingsSeparator } from '../../utils/settings/settings-field'
import { provideSegmentedFit } from '../../composables/settings/segmented-fit'
import UFormField from '@nuxt/ui/components/FormField.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import TerminalSettingsDialog from '../terminal/TerminalSettingsDialog.vue'
import ContentFontSettings from './ContentFontSettings.vue'
import { useContentFontEditor } from '../../composables/settings/content-font-editor'
import type { CliSettings, GlobalSettings } from '../../../../shared/settings'
import { inputMode, useMobileLayout } from '../../composables/mobile-layout'
import { uiScale, uiScaleLimits, uiZoom } from '../../composables/ui-scale'
import { cutoutPosition, cutoutWidth, type CutoutPosition } from '../../composables/display-cutout'
import {
  developerMode,
  viewportFit,
  interactiveWidget,
  viewportReloadRequired,
} from '../../composables/developer-mode'
import {
  keepScreenAwake,
  retryScreenWakeLock,
  screenWakeLockState,
  screenWakeLockUnavailable,
} from '../../composables/screen-wake-lock'
import {
  notificationSoundEnabled,
  notificationSystemEnabled,
  notificationSoundSupported,
  systemNotificationSupported,
  systemNotificationPermission,
  systemNotificationRequesting,
  notificationSettingsError,
  setNotificationSound,
  setSystemNotifications,
  refreshNotificationPermission,
  testNotificationSound,
  testSystemNotification,
} from '../../composables/notifications/notification-settings'
import LanguageSelect from '../LanguageSelect.vue'
import PwaControls from '../PwaControls.vue'
import { frontendBuild } from '../../utils/build-info'
import {
  clearDiagnosticLog,
  diagnosticLog,
  diagnosticLogStatus,
  downloadDiagnosticLog,
  refreshDiagnosticLogStatus,
} from '../../composables/diagnostic-log'
import { buildLabel } from '../../../../shared/build-info'
import { copyText } from '../../utils/clipboard'

const { t, n, d } = useI18n()
const scope = ref('local')
// The panels are rendered here, beside the tab list, so both can be laid out at once (below). Each
// takes the id reka gives a panel (`<base>-content-<value>`) and names its tab as its label; the
// tab, which links to its panel only when reka renders it, is pointed at it the same way.
const tabList = ref<{ $el: HTMLElement }>()
const tabIds = ref<Record<string, { panel: string; tab: string }>>({})
function linkTabs() {
  const tabs = tabList.value?.$el.querySelectorAll<HTMLElement>('[role=tab]') ?? []
  const ids: Record<string, { panel: string; tab: string }> = {}
  for (const tab of tabs) {
    const value = tab.id.match(/-trigger-(.+)$/u)?.[1]
    if (!value) continue
    ids[value] = { tab: tab.id, panel: tab.id.replace(/-trigger-(.+)$/u, '-content-$1') }
    tab.setAttribute('aria-controls', ids[value].panel)
  }
  tabIds.value = ids
}
watch(tabList, () => void nextTick(linkTabs))
// One panel is laid out at a time: the dialog is as tall as the panel it shows, and a change of
// height (the other tab, a group that unfolds) animates instead of jumping. Both stay mounted, so
// each keeps its state; the one not shown is out of flow and takes no height.
const panels = ref<HTMLElement>()
const panelHeight = ref<string>()
const resizing = ref(false)
let resizeObserver: ResizeObserver | undefined
let resizeTimer: ReturnType<typeof setTimeout> | undefined
let watched: HTMLElement | undefined
function fitPanel() {
  const active = panels.value?.querySelector<HTMLElement>('.settings-panel[data-active="true"]')
  if (!active) return
  if (active !== watched) {
    resizeObserver?.disconnect()
    watched = active
    resizeObserver = new ResizeObserver(() => fitPanel())
    resizeObserver.observe(active)
  }
  // The dialog scales in as it opens; a transformed rect would measure the scale, not the panel.
  const height = getComputedStyle(active).height
  if (height === panelHeight.value) return
  if (panelHeight.value !== undefined) {
    resizing.value = true
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => (resizing.value = false), 200)
  }
  panelHeight.value = height
}
watch([panels, scope], () => nextTick(fitPanel), { flush: 'post', immediate: true })
onMounted(fitPanel)
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  clearTimeout(resizeTimer)
})
// Both panels share the dialog's scroll: a switch starts the other panel at its top.
watch(scope, () => panels.value?.closest('[data-slot=body]')?.scrollTo({ top: 0 }))
const scopes = computed(() => [
  { label: t('settings.local'), value: 'local' },
  { label: t('settings.global'), value: 'global' },
])

const props = defineProps<{ open: boolean; settings: GlobalSettings; hasDisplayCutout?: boolean }>()
const emit = defineEmits<{
  close: []
  saved: [settings: GlobalSettings]
  error: [message: string]
}>()
const mobile = useMobileLayout()
const fullVersionLabel = buildLabel(frontendBuild)
function copyVersion() {
  void copyText(JSON.stringify(frontendBuild, null, 2))
}
watch(
  () => props.open,
  (open) => {
    if (open) refreshNotificationPermission()
  },
  { immediate: true },
)
const systemNotificationStatus = computed(() =>
  !systemNotificationSupported.value
    ? window.isSecureContext
      ? 'common.unsupportedBrowser'
      : 'common.httpsRequired'
    : systemNotificationPermission.value === 'denied'
      ? 'settings.notificationPermissionDenied'
      : '',
)
let disposed = false
const testingNotification = ref<'sound' | 'system'>()
let notificationTestRevision = 0
watch(
  () => props.open,
  () => {
    notificationTestRevision++
    testingNotification.value = undefined
  },
)
async function testNotification(kind: 'sound' | 'system') {
  if (testingNotification.value || systemNotificationRequesting.value) return
  const revision = ++notificationTestRevision
  testingNotification.value = kind
  const valid = () => !disposed && props.open && revision === notificationTestRevision
  try {
    if (kind === 'sound') await testNotificationSound(valid)
    else
      await testSystemNotification(
        t('settings.notificationTestTitle'),
        t('settings.notificationTestBody'),
        valid,
      )
  } finally {
    if (valid()) testingNotification.value = undefined
  }
}
const viewportFits = ['cover', 'contain'].map((value) => ({ value, label: value }))
// The stored log's size and the span of time it covers.
const logSummary = computed(() => {
  const status = diagnosticLogStatus.value
  if (!status) return ''
  const size =
    status.bytes < 1024 * 1024
      ? `${n(Math.ceil(status.bytes / 1024))} KB`
      : `${n(status.bytes / 1024 / 1024, { maximumFractionDigits: 1 })} MB`
  const time = (epoch: number) => d(epoch, { timeStyle: 'short' })
  return status.from && status.to ? `${size} · ${time(status.from)}–${time(status.to)}` : size
})
watch(
  () => props.open && diagnosticLog.value,
  (shown) => {
    if (shown) void refreshDiagnosticLogStatus()
  },
  { immediate: true },
)
const interactiveWidgets = ['resizes-content', 'resizes-visual', 'overlays-content']
const inputModes = computed(() => [
  { value: 'auto', label: t('settings.inputAuto') },
  { value: 'touch', label: t('settings.inputTouch') },
  { value: 'keyboard', label: t('settings.inputKeyboard') },
])
const cutoutPositions = computed<Array<{ value: CutoutPosition; label: string }>>(() => [
  { value: 'left', label: t('settings.left') },
  { value: 'center', label: t('settings.center') },
  { value: 'right', label: t('settings.right') },
])
const cutoutMaximum = computed(() =>
  Math.max(
    0,
    Math.min(240, Math.min(window.screen.width, window.screen.height) - 176 * uiZoom.value),
  ),
)
const displayedCutoutWidth = computed({
  get: () => Math.max(0, Math.min(cutoutWidth.value, cutoutMaximum.value)),
  set: (width: number) => {
    cutoutWidth.value = width
  },
})
const fontEditor = useContentFontEditor(
  () => props.settings,
  () => props.open,
  {
    saved: (value) => emit('saved', value),
    error: (message) => emit('error', message),
  },
)
const canReload = computed(() => fontEditor.canReload)
function reloadPage() {
  if (canReload.value) window.location.reload()
}
const subdialog = ref<
  'terminal' | 'font' | 'features' | 'recording' | 'cli' | 'automation' | 'assets'
>()
// One row layout for every setting; status text sits under the label.
const field = settingsField
const view = useViewStore()
// What every connection's CLI may do unless it says otherwise. Only the field changed is sent, so
// devices changing different ones never undo each other; the shared state brings it back.
function saveCli(cli: Partial<CliSettings>) {
  const changed = Object.fromEntries(
    Object.entries(cli).filter(
      ([key, value]) => props.settings.cli[key as keyof CliSettings] !== value,
    ),
  )
  if (Object.keys(changed).length)
    void api('/api/settings', { method: 'PATCH', body: JSON.stringify({ cli: changed }) }).catch(
      notify.error,
    )
}
provideSegmentedFit()
const separator = settingsSeparator
// The switch shows on, off and waiting; text says only why the screen is not kept awake.
const wakeStatus = computed(
  () =>
    screenWakeLockUnavailable.value ||
    (!keepScreenAwake.value
      ? undefined
      : screenWakeLockState.value === 'denied'
        ? t('settings.wakeDenied')
        : screenWakeLockState.value === 'released'
          ? t('settings.wakePaused')
          : undefined),
)
const wakeRetry = computed(
  () =>
    !screenWakeLockUnavailable.value &&
    keepScreenAwake.value &&
    (screenWakeLockState.value === 'denied' || screenWakeLockState.value === 'released'),
)
// Notification failures belong to the row whose action failed; status text is announced.
const soundError = computed(
  () => notificationSettingsError.value === 'settings.notificationSoundFailed',
)
const soundStatus = computed(() =>
  soundError.value
    ? t(notificationSettingsError.value)
    : notificationSoundSupported.value
      ? undefined
      : t('common.unsupportedBrowser'),
)
const systemError = computed(() => !!notificationSettingsError.value && !soundError.value)
const systemStatus = computed(() =>
  systemError.value
    ? t(notificationSettingsError.value)
    : systemNotificationStatus.value
      ? t(systemNotificationStatus.value)
      : undefined,
)
function close(open = false) {
  if (open) return
  fontEditor.settle()
  subdialog.value = undefined
  emit('close')
}
onBeforeUnmount(() => {
  disposed = true
  fontEditor.dispose()
})
defineExpose({ close })
</script>

<template>
  <UModal
    v-if="open"
    :open="true"
    :title="t('common.settings')"
    :ui="{
      content: 'settings-modal [--dialog-width:28rem]',
      header: 'border-b-0 pb-2 sm:pb-2',
      body: 'pt-0 sm:pt-0',
      footer: 'justify-between',
    }"
    @update:open="close"
  >
    <template #body>
      <!-- Local settings belong to this browser; global ones to every device of this instance.
           Every row is a horizontal UFormField: label (and status) left, control right.
           USeparator is the only divider between sections. The tab strip is the header's divider:
           it spans the dialog edge to edge, its labels start in the title's column, and the
           underline is exactly as wide as its label.
           The dialog is as tall as the panel it shows (fitPanel) and its height animates between
           panels; the hidden one keeps its state but is out of flow (out of focus and the
           accessibility tree), and the shown one fades in. -->
      <UTabs
        ref="tabList"
        v-model="scope"
        :items="scopes"
        :content="false"
        variant="link"
        :ui="{
          root: 'settings-tabs mb-4 items-stretch sm:mb-6',
          list: '-mx-4 w-auto gap-5 px-4 py-0 sm:-mx-6 sm:px-6',
          trigger: 'px-0 py-2.5',
        }"
      />
      <div
        ref="panels"
        class="settings-panels"
        :class="{ resizing }"
        :style="panelHeight ? { height: panelHeight } : undefined"
      >
        <div
          :id="tabIds.local?.panel"
          role="tabpanel"
          class="settings-panel"
          :aria-labelledby="tabIds.local?.tab"
          :data-active="scope === 'local'"
          :inert="scope !== 'local' || undefined"
        >
          <section class="settings-section">
            <UFormField :label="t('common.language')" orientation="horizontal" :ui="field"
              ><LanguageSelect
            /></UFormField>
            <UFormField :label="t('settings.inputMode')" orientation="horizontal" :ui="field"
              ><SegmentedControl
                v-model="inputMode"
                :items="inputModes"
                :label="t('settings.inputMode')"
            /></UFormField>
            <UFormField :label="t('settings.uiScale')" orientation="horizontal" :ui="field"
              ><ZoomStepper
                v-model="uiScale"
                :range="uiScaleLimits"
                :label="t('settings.uiScale')"
                @reset="uiScale = 100"
            /></UFormField>
            <UFormField
              :label="t('terminal.settings.defaults')"
              orientation="horizontal"
              :ui="field"
              ><UButton
                color="neutral"
                variant="outline"
                size="sm"
                @click="subdialog = 'terminal'"
                >{{ t('common.open') }}</UButton
              ></UFormField
            >
            <UFormField :label="t('settings.features')" orientation="horizontal" :ui="field"
              ><UButton
                color="neutral"
                variant="outline"
                size="sm"
                @click="subdialog = 'features'"
                >{{ t('common.open') }}</UButton
              ></UFormField
            >
          </section>
          <template v-if="mobile && hasDisplayCutout">
            <USeparator :label="t('settings.cutout')" :ui="separator" />
            <section class="settings-section" :aria-label="t('settings.cutout')">
              <UFormField :label="t('settings.position')" orientation="horizontal" :ui="field"
                ><SegmentedControl
                  v-model="cutoutPosition"
                  :items="cutoutPositions"
                  :label="t('settings.position')"
              /></UFormField>
              <UFormField :label="t('settings.width')" :hint="`${n(displayedCutoutWidth)} px`">
                <USlider
                  v-model="displayedCutoutWidth"
                  class="w-full"
                  :min="0"
                  :max="cutoutMaximum"
                  :step="1"
                  size="sm"
                  :disabled="cutoutMaximum === 0"
                  :aria-label="t('settings.width')"
                  :aria-valuetext="`${n(displayedCutoutWidth)} px`"
                />
              </UFormField>
            </section>
          </template>
          <USeparator :label="t('settings.notifications')" :ui="separator" />
          <section class="settings-section" :aria-label="t('settings.notifications')">
            <UFormField
              :label="t('settings.notificationSound')"
              orientation="horizontal"
              :ui="field"
              class="notification-setting-row"
            >
              <template v-if="soundStatus" #description
                ><span
                  :role="soundError ? 'alert' : 'status'"
                  :class="{ 'text-error': soundError }"
                  >{{ soundStatus }}</span
                ></template
              >
              <div class="settings-controls">
                <UButton
                  type="button"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :loading="testingNotification === 'sound'"
                  :disabled="
                    !notificationSoundSupported ||
                    !!testingNotification ||
                    systemNotificationRequesting
                  "
                  :aria-label="t('settings.testSound')"
                  @click="testNotification('sound')"
                  >{{ t('settings.test') }}</UButton
                >
                <USwitch
                  :model-value="notificationSoundEnabled"
                  :disabled="!notificationSoundSupported"
                  :aria-label="t('settings.notificationSound')"
                  @update:model-value="setNotificationSound"
                />
              </div>
            </UFormField>
            <UFormField
              :label="t('settings.systemNotifications')"
              orientation="horizontal"
              :ui="field"
              class="notification-setting-row"
            >
              <template v-if="systemStatus" #description
                ><span
                  :role="systemError ? 'alert' : 'status'"
                  :class="{ 'text-error': systemError }"
                  >{{ systemStatus }}</span
                ></template
              >
              <div class="settings-controls">
                <UButton
                  type="button"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :loading="testingNotification === 'system'"
                  :disabled="
                    !systemNotificationSupported ||
                    systemNotificationPermission === 'denied' ||
                    systemNotificationRequesting ||
                    !!testingNotification
                  "
                  :aria-label="t('settings.testSystemNotification')"
                  @click="testNotification('system')"
                  >{{ t('settings.test') }}</UButton
                >
                <USwitch
                  :model-value="
                    systemNotificationSupported &&
                    notificationSystemEnabled &&
                    systemNotificationPermission === 'granted'
                  "
                  :disabled="!systemNotificationSupported"
                  :loading="systemNotificationRequesting"
                  :aria-label="t('settings.systemNotifications')"
                  @update:model-value="setSystemNotifications"
                />
              </div>
            </UFormField>
          </section>
          <USeparator :ui="separator" />
          <section class="settings-section">
            <UFormField :label="t('settings.keepAwake')" orientation="horizontal" :ui="field">
              <template v-if="wakeStatus" #description
                ><span role="status">{{ wakeStatus }}</span></template
              >
              <div class="settings-controls">
                <UButton
                  v-if="wakeRetry"
                  type="button"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :aria-label="t('settings.retryWake')"
                  @click="retryScreenWakeLock"
                  >{{ t('common.retry') }}</UButton
                >
                <USwitch
                  :model-value="!screenWakeLockUnavailable && keepScreenAwake"
                  :disabled="!!screenWakeLockUnavailable"
                  :loading="keepScreenAwake && screenWakeLockState === 'pending'"
                  :aria-label="t('settings.keepAwake')"
                  @update:model-value="keepScreenAwake = $event"
                />
              </div>
            </UFormField>
            <PwaControls :can-reload="canReload" :field="field" />
          </section>
          <USeparator :ui="separator" />
          <section class="settings-section">
            <UFormField :label="t('settings.developerMode')" orientation="horizontal" :ui="field">
              <USwitch v-model="developerMode" :aria-label="t('settings.developerMode')" />
            </UFormField>
            <template v-if="developerMode">
              <UFormField
                label="viewport-fit"
                orientation="horizontal"
                :ui="{ ...field, label: `${field.label} font-mono font-normal text-muted` }"
                ><SegmentedControl v-model="viewportFit" :items="viewportFits" label="viewport-fit"
              /></UFormField>
              <UFormField
                label="interactive-widget"
                orientation="horizontal"
                :ui="{ ...field, label: `${field.label} font-mono font-normal text-muted` }"
                ><USelect
                  v-model="interactiveWidget"
                  :items="interactiveWidgets"
                  color="neutral"
                  class="w-36 max-w-full"
                  aria-label="interactive-widget"
              /></UFormField>
              <UFormField :label="t('settings.diagnosticLog')" orientation="horizontal" :ui="field">
                <template v-if="diagnosticLog && logSummary" #description
                  ><span class="tabular-nums">{{ logSummary }}</span></template
                >
                <div class="flex items-center gap-2">
                  <template v-if="diagnosticLog">
                    <UButton
                      type="button"
                      color="neutral"
                      variant="outline"
                      size="sm"
                      icon="i-lucide-download"
                      :label="t('settings.downloadLog')"
                      @click="downloadDiagnosticLog()"
                    />
                    <UButton
                      type="button"
                      color="neutral"
                      variant="outline"
                      size="sm"
                      icon="i-lucide-trash-2"
                      :label="t('settings.clearLog')"
                      @click="clearDiagnosticLog()"
                    />
                  </template>
                  <USwitch v-model="diagnosticLog" :aria-label="t('settings.diagnosticLog')" />
                </div>
              </UFormField>
            </template>
            <UFormField
              v-if="developerMode || viewportReloadRequired"
              :label="t('settings.reload')"
              orientation="horizontal"
              :ui="field"
            >
              <template v-if="viewportReloadRequired" #description
                ><span role="status">{{ t('settings.reloadRequired') }}</span></template
              >
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                size="sm"
                :disabled="!canReload"
                :title="canReload ? undefined : t('settings.finishFont')"
                @click="reloadPage"
                >{{ t('settings.reloadAction') }}</UButton
              >
            </UFormField>
          </section>
        </div>
        <div
          :id="tabIds.global?.panel"
          role="tabpanel"
          class="settings-panel"
          :aria-labelledby="tabIds.global?.tab"
          :data-active="scope === 'global'"
          :inert="scope !== 'global' || undefined"
        >
          <section class="settings-section">
            <UFormField :label="t('settings.contentFont')" orientation="horizontal" :ui="field"
              ><UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'font'">{{
                t('common.open')
              }}</UButton></UFormField
            >
            <UFormField :label="t('assets.title')" orientation="horizontal" :ui="field"
              ><UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'assets'">{{
                t('common.open')
              }}</UButton></UFormField
            >
            <!-- Each group opens as a dialog of its own, as terminal defaults, features and the
                 content font do. A group the server does not have (before 0.7.0) has no row. -->
            <UFormField
              v-if="settings.recording"
              :label="t('settings.recording')"
              orientation="horizontal"
              :ui="field"
              ><UButton
                color="neutral"
                variant="outline"
                size="sm"
                @click="subdialog = 'recording'"
                >{{ t('common.open') }}</UButton
              ></UFormField
            >
            <UFormField
              v-if="settings.cli"
              :label="t('settings.cli')"
              orientation="horizontal"
              :ui="field"
              ><UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'cli'">{{
                t('common.open')
              }}</UButton></UFormField
            >
            <UFormField
              v-if="settings.automation && view.features.includes('automation')"
              :label="t('automation.title')"
              orientation="horizontal"
              :ui="field"
              ><UButton
                color="neutral"
                variant="outline"
                size="sm"
                @click="subdialog = 'automation'"
                >{{ t('common.open') }}</UButton
              ></UFormField
            >
          </section>
        </div>
      </div>
    </template>
    <template #footer>
      <UButton
        type="button"
        color="neutral"
        variant="link"
        class="settings-version"
        :title="`${t('settings.copyFrontendVersion')}: ${fullVersionLabel}`"
        :aria-label="`${t('settings.copyFrontendVersion')}: ${fullVersionLabel}`"
        @click="copyVersion"
      >
        <span class="settings-version-number">{{ frontendBuild.version }}</span
        ><span
          v-if="frontendBuild.revision || frontendBuild.dirty"
          class="settings-version-revision"
          >{{
            `${frontendBuild.revision ? `· ${frontendBuild.revision.slice(0, 7)}` : ''}${frontendBuild.dirty ? ' *' : ''}`
          }}</span
        >
      </UButton>
      <UButton color="neutral" variant="outline" class="settings-done" @click="close()">{{
        t('common.done')
      }}</UButton>
    </template>
  </UModal>
  <FeaturesDialog v-if="open && subdialog === 'features'" @close="subdialog = undefined" />
  <TerminalSettingsDialog
    :open="open && subdialog === 'terminal'"
    defaults-mode
    @close="subdialog = undefined"
  />
  <UModal
    v-if="open && subdialog === 'font'"
    :open="true"
    :title="t('settings.contentFont')"
    :ui="{ content: '[--dialog-width:28rem]' }"
    @update:open="
      (value) => {
        if (!value) {
          fontEditor.settle()
          subdialog = undefined
        }
      }
    "
  >
    <template #body><ContentFontSettings :editor="fontEditor" /></template>
  </UModal>
  <SettingsGroupDialog
    :open="open && subdialog === 'recording'"
    :title="t('settings.recording')"
    @close="subdialog = undefined"
  >
    <RecordingLimits v-if="settings.recording" :field="field" />
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'cli'"
    :title="t('settings.cli')"
    @close="subdialog = undefined"
  >
    <CliSettingsFields
      v-if="settings.cli"
      :model-value="settings.cli"
      @update:model-value="saveCli"
    />
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'automation'"
    :title="t('automation.title')"
    @close="subdialog = undefined"
  >
    <AutomationSettings v-if="settings.automation" :field="field" :settings="settings.automation" />
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'assets'"
    :title="t('assets.title')"
    @close="subdialog = undefined"
  >
    <AssetVersionLimit :field="field" :shown="scope === 'global'" />
  </SettingsGroupDialog>
</template>

<style scoped>
/* The shown panel gives the dialog its height; a change of height animates, clipped while it
   moves so the panel never spills over the footer. The other panel keeps its state out of flow,
   invisible and out of focus and the accessibility tree; the shown one fades in. */
.settings-panels {
  position: relative;
  transition: height var(--duration) ease;
}
.settings-panels.resizing {
  overflow: hidden;
}
.settings-panel {
  min-width: 0;
}
.settings-panel[data-active='false'] {
  position: absolute;
  inset-inline: 0;
  top: 0;
  visibility: hidden;
}
.settings-panel[data-active='true'] {
  animation: settings-panel-in var(--duration) ease-out;
}
@keyframes settings-panel-in {
  from {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .settings-panel[data-active='true'] {
    animation: none;
  }
}
.settings-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding-block: 14px;
}
.settings-section:first-child {
  padding-top: 0;
}
.settings-section:last-child {
  padding-bottom: 0;
}
.settings-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.settings-version {
  flex: 1;
  min-width: 0;
  justify-content: flex-start;
  gap: 5px;
  padding: 0;
  font-size: var(--text-2xs);
  font-weight: 400;
  white-space: nowrap;
}
.settings-version-number {
  flex: none;
}
.settings-version-revision {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
