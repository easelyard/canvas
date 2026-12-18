<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UColorModeSelect from '@nuxt/ui/components/color-mode/ColorModeSelect.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import USlider from '@nuxt/ui/components/Slider.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import FeaturesDialog from './FeaturesDialog.vue'
import SettingsGroupDialog from './SettingsGroupDialog.vue'
import AssetVersionLimit from './AssetVersionLimit.vue'
import RecordingLimits from './RecordingLimits.vue'
import DeviceHistorySettings from './DeviceHistorySettings.vue'
import AutomationSettings from './AutomationSettings.vue'
import InstallCommand from '../InstallCommand.vue'
import CliSettingsFields from './CliSettingsFields.vue'
import { api } from '../../api/api'
import { notify } from '../../composables/notify'
import { useViewStore } from '../../stores/view'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import SegmentedControl from '../SegmentedControl.vue'
import ZoomStepper from '../ZoomStepper.vue'
import { settingsField, settingsSeparator } from '../../utils/settings/settings-field'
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
import { uiLocale } from '../../plugins/i18n'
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
// The tab panels are UTabs' own, and only the one shown is mounted: a control inside a panel
// never measures itself while hidden, so it appears where it belongs rather than animating from
// nothing. The strip's height is the panel's, animated (below), so Local and Global hand the
// dialog between their heights instead of jumping; a panel that grows later grows smoothly too.
// A switch starts the shown panel at the top of the dialog's one scroll container.
const tabs = ref<{ $el: HTMLElement }>()
const { height: tabsHeight } = useElementSize(() => tabs.value?.$el, undefined, {
  box: 'border-box',
})
watch(scope, () => tabs.value?.$el.closest('[data-slot=body]')?.scrollTo({ top: 0 }))
const scopes = computed(() => [
  { label: t('settings.local'), value: 'local', slot: 'local' },
  { label: t('settings.global'), value: 'global', slot: 'global' },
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
// Keep all local choices aligned, including the optional cutout and developer settings.
const localSelect = {
  color: 'neutral',
  class: 'w-48 max-w-[calc(100cqi-6rem)]',
  ui: { content: 'min-w-max' },
} as const
const viewportFits = ['cover', 'contain']
const interactiveWidgets = ['resizes-content', 'resizes-visual', 'overlays-content']
const micaOptions = computed(() => [
  { value: 'off', label: t('settings.off') },
  { value: 'subtle', label: t('settings.micaSubtle') },
  { value: 'standard', label: t('settings.micaStandard') },
])
const inputModes = computed(() => [
  { value: 'auto', label: t('settings.inputAuto') },
  { value: 'touch', label: t('settings.inputTouch') },
  { value: 'keyboard', label: t('settings.inputKeyboard') },
])
const mac = /Mac/.test(navigator.platform)
const panModifiers = computed(() => [
  { value: 'alt', label: mac ? 'Option' : 'Alt' },
  { value: 'ctrl-alt', label: mac ? 'Control + Option' : 'Ctrl + Alt' },
  { value: 'off', label: t('settings.off') },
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
  | 'terminal'
  | 'terminalTheme'
  | 'font'
  | 'features'
  | 'recording'
  | 'cli'
  | 'automation'
  | 'assets'
  | 'devices'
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
const terminalThemes = computed(() =>
  (['light', 'dark'] as const).map((value) => ({
    value,
    label: uiLocale.value.messages.colorMode[value],
  })),
)
function saveTerminalTheme(terminalTheme: GlobalSettings['terminalTheme']) {
  if (terminalTheme !== props.settings.terminalTheme)
    void api('/api/settings', { method: 'PATCH', body: JSON.stringify({ terminalTheme }) }).catch(
      notify.error,
    )
}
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
      body: 'p-0 sm:p-0',
      footer: 'justify-between',
    }"
    @update:open="close"
  >
    <template #body>
      <!-- Local settings belong to this browser; global ones to every device of this instance.
           Every row is a horizontal UFormField: label (and status) left, control right.
           USeparator is the only divider between sections. The tab strip is the header's divider:
           it spans the dialog edge to edge, its labels start in the title's column, and the
           underline is exactly as wide as its label. The strip's height follows the panel shown,
           through the transition on its wrapper. -->
      <div class="settings-tabs" :style="tabsHeight ? { height: `${tabsHeight}px` } : undefined">
        <UTabs
          ref="tabs"
          v-model="scope"
          :items="scopes"
          :unmount-on-hide="true"
          variant="link"
          :ui="{
            root: 'items-stretch',
            list: 'gap-5 px-4 py-0 sm:px-6',
            content: 'p-4 sm:p-6',
            trigger: 'px-0 py-2.5',
          }"
        >
          <template #local>
            <section class="settings-section">
              <UFormField :label="t('common.language')" orientation="horizontal" :ui="field">
                <LanguageSelect v-bind="localSelect" />
              </UFormField>
              <UFormField :label="t('settings.theme')" orientation="horizontal" :ui="field">
                <UColorModeSelect
                  v-bind="localSelect"
                  :ui="{ ...localSelect.ui, leading: 'hidden', base: 'ps-2.5' }"
                  :aria-label="t('settings.theme')"
                />
              </UFormField>
              <UFormField :label="t('settings.mica')" orientation="horizontal" :ui="field">
                <USelect
                  v-bind="localSelect"
                  v-model="view.mica"
                  :items="micaOptions"
                  :aria-label="t('settings.mica')"
                />
              </UFormField>
              <UFormField :label="t('settings.inputMode')" orientation="horizontal" :ui="field">
                <USelect
                  v-bind="localSelect"
                  v-model="inputMode"
                  :items="inputModes"
                  :aria-label="t('settings.inputMode')"
                />
              </UFormField>
              <UFormField :label="t('settings.panModifier')" orientation="horizontal" :ui="field">
                <USelect
                  v-bind="localSelect"
                  v-model="view.panModifier"
                  :items="panModifiers"
                  :aria-label="t('settings.panModifier')"
                />
              </UFormField>
              <UFormField :label="t('settings.uiScale')" orientation="horizontal" :ui="field">
                <ZoomStepper
                  v-model="uiScale"
                  :range="uiScaleLimits"
                  :label="t('settings.uiScale')"
                  @reset="uiScale = 100"
                />
              </UFormField>
              <UFormField
                :label="t('terminal.settings.defaults')"
                orientation="horizontal"
                :ui="field"
              >
                <UButton
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="subdialog = 'terminal'"
                >
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <UFormField :label="t('settings.features')" orientation="horizontal" :ui="field">
                <UButton
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="subdialog = 'features'"
                >
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
            </section>
            <template v-if="mobile && hasDisplayCutout">
              <USeparator :label="t('settings.cutout')" :ui="separator" />
              <section class="settings-section" :aria-label="t('settings.cutout')">
                <UFormField :label="t('settings.position')" orientation="horizontal" :ui="field">
                  <USelect
                    v-bind="localSelect"
                    v-model="cutoutPosition"
                    :items="cutoutPositions"
                    :aria-label="t('settings.position')"
                  />
                </UFormField>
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
                <template v-if="soundStatus" #description>
                  <span
                    :role="soundError ? 'alert' : 'status'"
                    :class="{ 'text-error': soundError }"
                  >
                    {{ soundStatus }}
                  </span>
                </template>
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
                  >
                    {{ t('settings.test') }}
                  </UButton>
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
                <template v-if="systemStatus" #description>
                  <span
                    :role="systemError ? 'alert' : 'status'"
                    :class="{ 'text-error': systemError }"
                  >
                    {{ systemStatus }}
                  </span>
                </template>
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
                  >
                    {{ t('settings.test') }}
                  </UButton>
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
                <template v-if="wakeStatus" #description>
                  <span role="status">{{ wakeStatus }}</span>
                </template>
                <div class="settings-controls">
                  <UButton
                    v-if="wakeRetry"
                    type="button"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :aria-label="t('settings.retryWake')"
                    @click="retryScreenWakeLock"
                  >
                    {{ t('common.retry') }}
                  </UButton>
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
                >
                  <USelect
                    v-bind="localSelect"
                    v-model="viewportFit"
                    :items="viewportFits"
                    aria-label="viewport-fit"
                  />
                </UFormField>
                <UFormField
                  label="interactive-widget"
                  orientation="horizontal"
                  :ui="{ ...field, label: `${field.label} font-mono font-normal text-muted` }"
                >
                  <USelect
                    v-bind="localSelect"
                    v-model="interactiveWidget"
                    :items="interactiveWidgets"
                    aria-label="interactive-widget"
                  />
                </UFormField>
                <UFormField
                  :label="t('settings.diagnosticLog')"
                  orientation="horizontal"
                  :ui="field"
                >
                  <template v-if="diagnosticLog && logSummary" #description>
                    <span class="tabular-nums">{{ logSummary }}</span>
                  </template>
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
                <template v-if="viewportReloadRequired" #description>
                  <span role="status">{{ t('settings.reloadRequired') }}</span>
                </template>
                <UButton
                  type="button"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  :disabled="!canReload"
                  :title="canReload ? undefined : t('settings.finishFont')"
                  @click="reloadPage"
                >
                  {{ t('settings.reloadAction') }}
                </UButton>
              </UFormField>
            </section>
          </template>
          <template #global>
            <section class="settings-section">
              <UFormField :label="t('settings.contentFont')" orientation="horizontal" :ui="field">
                <UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'font'">
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <UFormField
                v-if="settings.terminalTheme"
                :label="t('settings.terminal')"
                orientation="horizontal"
                :ui="field"
              >
                <UButton
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="subdialog = 'terminalTheme'"
                >
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <UFormField :label="t('assets.title')" orientation="horizontal" :ui="field">
                <UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'assets'">
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <!-- Each group opens as a dialog of its own, as terminal defaults, features and the
                 content font do. -->
              <UFormField :label="t('settings.recording')" orientation="horizontal" :ui="field">
                <UButton
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="subdialog = 'recording'"
                >
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <UFormField :label="t('settings.cli')" orientation="horizontal" :ui="field">
                <UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'cli'">
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <UFormField
                v-if="view.features.includes('automation')"
                :label="t('automation.title')"
                orientation="horizontal"
                :ui="field"
              >
                <UButton
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="subdialog = 'automation'"
                >
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
              <UFormField :label="t('devices.title')" orientation="horizontal" :ui="field">
                <UButton color="neutral" variant="outline" size="sm" @click="subdialog = 'devices'">
                  {{ t('common.open') }}
                </UButton>
              </UFormField>
            </section>
          </template>
        </UTabs>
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
        <span class="settings-version-number">{{ frontendBuild.version }}</span>
        <span
          v-if="frontendBuild.revision || frontendBuild.dirty"
          class="settings-version-revision"
        >
          {{
            `${frontendBuild.revision ? `· ${frontendBuild.revision.slice(0, 7)}` : ''}${frontendBuild.dirty ? ' *' : ''}`
          }}
        </span>
      </UButton>
      <UButton color="neutral" variant="outline" class="settings-done" @click="close()">
        {{ t('common.done') }}
      </UButton>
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
    :open="open && subdialog === 'terminalTheme'"
    :title="t('settings.terminal')"
    @close="subdialog = undefined"
  >
    <UFormField :label="t('settings.theme')" orientation="horizontal" :ui="field">
      <SegmentedControl
        :model-value="settings.terminalTheme"
        :items="terminalThemes"
        :label="t('settings.theme')"
        @update:model-value="saveTerminalTheme"
      />
    </UFormField>
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'recording'"
    :title="t('settings.recording')"
    @close="subdialog = undefined"
  >
    <RecordingLimits :field="field" />
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'cli'"
    :title="t('settings.cli')"
    @close="subdialog = undefined"
  >
    <template #actions><InstallCommand /></template>
    <CliSettingsFields :model-value="settings.cli" @update:model-value="saveCli" />
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'automation'"
    :title="t('automation.title')"
    @close="subdialog = undefined"
  >
    <AutomationSettings :field="field" :settings="settings.automation" />
  </SettingsGroupDialog>
  <SettingsGroupDialog
    :open="open && subdialog === 'devices'"
    :title="t('devices.title')"
    @close="subdialog = undefined"
  >
    <DeviceHistorySettings :field="field" :settings="settings.devices" />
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
.settings-tabs {
  overflow: clip;
  transition: height var(--duration) ease-out;
}
.settings-section {
  container-type: inline-size;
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
