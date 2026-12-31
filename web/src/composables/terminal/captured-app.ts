import { computed, nextTick } from 'vue'
import { apiContext, isCurrentApi } from '../../api/api.ts'
import { isMarkdownFile } from '../../utils/notes/markdown-file.ts'
import { reloadFrame } from '../files/retained-frame.ts'
import { requestTrustedPreview } from '../files/trusted-preview.ts'
import { captureTrusted, trustCapture } from './capture-trust.ts'
import { setCaptureVisible } from './capture.ts'
import type { MountedTerminal } from './mounted-terminal.ts'

/** The web app a window's program serves, which can take the terminal's place in its card. */
export function useCapturedApp(
  terminalId: string,
  { terminal, app, appShowing }: MountedTerminal,
  focusApp: () => void = () => {},
) {
  /** A page of the user's own files runs only once the user has said so. */
  const trusted = computed(
    () =>
      !!app.value &&
      (app.value.preview !== 'static' ||
        captureTrusted(terminalId, app.value.id) ||
        isMarkdownFile(new URL(app.value.url).pathname)),
  )
  function withTrust(run: (url: string, context: ReturnType<typeof apiContext>) => void) {
    const current = app.value,
      context = apiContext()
    if (!current) return
    if (trusted.value) return run(current.url, context)
    requestTrustedPreview(current.title, () => {
      if (!isCurrentApi(context) || app.value?.id !== current.id) return
      trustCapture(terminalId, current.id)
      run(current.url, context)
    })
  }
  return {
    trusted,
    show: () => {
      const id = app.value?.id
      withTrust((_url, context) => {
        setCaptureVisible(terminalId, true)
        void nextTick().then(() => {
          if (!isCurrentApi(context) || app.value?.id !== id || !appShowing.value || !trusted.value)
            return
          focusApp()
        })
      })
    },
    reload: () => {
      const current = app.value
      if (current) reloadFrame(`capture:${current.id}`)
    },
    open: () => withTrust((url) => window.open(url, '_blank', 'noopener,noreferrer')),
    /** Back to the terminal, which takes the focus. */
    async hide() {
      const current = terminal.value,
        context = apiContext()
      setCaptureVisible(terminalId, false)
      await nextTick()
      if (isCurrentApi(context) && !appShowing.value && terminal.value === current) current?.focus()
    },
  }
}
