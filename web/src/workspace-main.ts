import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ui from '@nuxt/ui/vue-plugin'
import App from './App.vue'
import { followInstance, router } from './plugins/router.ts'
import { initializeViewportPolicy } from './composables/developer-mode.ts'
// The diagnostic log follows the page from its start when it is on.
import './composables/diagnostic-log.ts'
import { initializePwa } from './plugins/pwa.ts'
import { i18n, watchDocumentLocale } from './plugins/i18n.ts'
import { initializeStatusPulse } from './utils/status-pulse.ts'
import { initializeUiScale } from './composables/ui-scale.ts'
import { cardHeaderHeight } from '../../shared/window-size.ts'
import './assets/css/ui.css'
import 'virtual:canvas-fonts.css'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/minimap/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'
import './assets/css/base.css'
import './assets/css/mica.css'
import './assets/css/motion.css'

document.documentElement.style.setProperty('--card-header-height', `${cardHeaderHeight / 16}rem`)
initializeViewportPolicy()
initializeUiScale()
initializePwa((path) => void router.push(path))
initializeStatusPulse()
watchDocumentLocale()
const app = createApp(App).use(createPinia()).use(router).use(i18n).use(ui)
void followInstance().then(() => app.mount('#app'))
