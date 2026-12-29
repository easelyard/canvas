import { ref, watch } from 'vue'
import type { GlobalSettings } from '../../../../shared/settings.ts'
import { apiRevision } from '../../api/api.ts'
import { setTerminalFont } from '../terminal/terminal-presentation.ts'
import { notify } from '../notify.ts'
import { buildFontPresentation, ensureContentFont } from '../../utils/settings/fonts.ts'

/** CSS variables for note, file and terminal text; empty until the first font has loaded. */
export const contentFontStyle = ref<Record<string, string>>({})
export const appliedContentFont = ref('')
let signature = ''
let revision = 0

// The next session's font is its own to load.
watch(
  apiRevision,
  () => {
    revision++
    signature = ''
  },
  { flush: 'sync' },
)

/** Load and present the shared content font; an unchanged setting is not loaded again. */
export function applyContentFont(settings: GlobalSettings['contentFont']) {
  const next = JSON.stringify(settings)
  if (next === signature) return
  signature = next
  const current = ++revision
  const config = { ...settings, stack: settings.stack.map((entry) => ({ ...entry })) }
  const apply = () => {
    if (current !== revision) return
    const presentation = buildFontPresentation(config)
    contentFontStyle.value = {
      '--content-font-family': presentation.family,
      '--content-font-features': presentation.features,
    }
    appliedContentFont.value = config.stack[0]?.family || ''
    setTerminalFont({
      family: presentation.family,
      ligatures: config.ligatures,
      features: presentation.features,
    })
  }
  apply()
  void ensureContentFont(config, apply).then(apply, (reason) => {
    if (current !== revision) return
    signature = ''
    notify.error(reason)
  })
}
