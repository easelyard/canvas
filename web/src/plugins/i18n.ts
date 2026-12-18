import { computed, watch } from 'vue'
import { usePreferredLanguages, useLocalStorage } from '@vueuse/core'
import { createI18n } from 'vue-i18n'
import { en as enUi, zh_cn as zhUi } from '@nuxt/ui/locale'
import zhCommon from '../locales/zh-CN/common.ts'
import enCommon from '../locales/en/common.ts'
import zhSettings from '../locales/zh-CN/settings.ts'
import enSettings from '../locales/en/settings.ts'
import zhApp from '../locales/zh-CN/app.ts'
import enApp from '../locales/en/app.ts'
import zhPanels from '../locales/zh-CN/panels.ts'
import enPanels from '../locales/en/panels.ts'
import zhTerminal from '../locales/zh-CN/terminal.ts'
import enTerminal from '../locales/en/terminal.ts'
import zhInstances from '../locales/zh-CN/instances.ts'
import enInstances from '../locales/en/instances.ts'
import zhCanvasUi from '../locales/zh-CN/canvas-ui.ts'
import enCanvasUi from '../locales/en/canvas-ui.ts'
import zhUrls from '../locales/zh-CN/urls.ts'
import enUrls from '../locales/en/urls.ts'
import zhWindowPicker from '../locales/zh-CN/window-picker.ts'
import enWindowPicker from '../locales/en/window-picker.ts'
import zhFileTransfer from '../locales/zh-CN/file-transfer.ts'
import enFileTransfer from '../locales/en/file-transfer.ts'
import zhAccount from '../locales/zh-CN/account.ts'
import enAccount from '../locales/en/account.ts'
import zhNotifications from '../locales/zh-CN/notifications.ts'
import enNotifications from '../locales/en/notifications.ts'
import zhAssets from '../locales/zh-CN/assets.ts'
import enAssets from '../locales/en/assets.ts'
import zhDevices from '../locales/zh-CN/devices.ts'
import enDevices from '../locales/en/devices.ts'
import zhAutomation from '../locales/zh-CN/automation.ts'
import enAutomation from '../locales/en/automation.ts'

export type AppLocale = 'zh-CN' | 'en'
export const languagePreference = useLocalStorage<'system' | AppLocale>('canvas:language', 'system')
const preferredLanguages = usePreferredLanguages()
const preferredLocale = computed<AppLocale>(() => {
  if (languagePreference.value === 'zh-CN' || languagePreference.value === 'en')
    return languagePreference.value
  for (const language of preferredLanguages.value) {
    if (/^zh(?:-|$)/i.test(language)) return 'zh-CN'
    if (/^en(?:-|$)/i.test(language)) return 'en'
  }
  return 'en'
})
const zh = {
  common: zhCommon,
  settings: zhSettings,
  app: zhApp,
  panels: zhPanels,
  terminal: zhTerminal,
  instances: zhInstances,
  canvasUi: zhCanvasUi,
  urls: zhUrls,
  windowPicker: zhWindowPicker,
  fileTransfer: zhFileTransfer,
  account: zhAccount,
  notifications: zhNotifications,
  assets: zhAssets,
  automation: zhAutomation,
  devices: zhDevices,
}
const en: typeof zh = {
  common: enCommon,
  settings: enSettings,
  app: enApp,
  panels: enPanels,
  terminal: enTerminal,
  instances: enInstances,
  canvasUi: enCanvasUi,
  urls: enUrls,
  windowPicker: enWindowPicker,
  fileTransfer: enFileTransfer,
  account: enAccount,
  notifications: enNotifications,
  assets: enAssets,
  automation: enAutomation,
  devices: enDevices,
}
export const i18n = createI18n({
  legacy: false,
  locale: preferredLocale.value,
  fallbackLocale: 'en',
  messages: { 'zh-CN': zh, en },
})
export const { t, te, locale } = i18n.global
export const uiLocale = computed(() => (locale.value === 'zh-CN' ? zhUi : enUi))
watch(
  preferredLocale,
  (value) => {
    locale.value = value
  },
  { flush: 'sync' },
)

export function watchDocumentLocale() {
  watch(
    locale,
    () => {
      document.documentElement.lang = locale.value
      document.documentElement.dir = uiLocale.value.dir || 'ltr'
    },
    { immediate: true, flush: 'sync' },
  )
}
