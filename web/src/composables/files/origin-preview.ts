import { ref } from 'vue'
import { isHtmlFile } from '../../utils/files/markup.ts'
import { api, apiContext, apiUrl, isCurrentApi } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { notify } from '../notify.ts'
import { requestTrustedPreview } from './trusted-preview.ts'

/** Open synchronously so an authenticated request cannot consume the browser's user gesture. */
export function useOriginPreview() {
  const busy = ref(false)
  /** `body` names which of a resource's files to preview, beside the API base. */
  function open(path: string, filename: string, body: Record<string, unknown> = {}) {
    if (isHtmlFile(filename))
      requestTrustedPreview(filename, () => {
        void launch(path, filename, body)
      })
    else void launch(path, filename, body)
  }
  async function launch(path: string, filename: string, body: Record<string, unknown>) {
    if (busy.value) return
    const tab = window.open('about:blank', '_blank')
    if (!tab) {
      notify.warning(t('panels.preview.popupBlocked'))
      return
    }
    tab.opener = null
    tab.document.title = filename
    tab.document.body.textContent = t('panels.preview.siteStarting')
    tab.document.documentElement.style.colorScheme = getComputedStyle(
      document.documentElement,
    ).colorScheme
    const context = apiContext()
    busy.value = true
    try {
      const result = await api<{ id: string; url: string }>(
        `${path}/preview`,
        {
          method: 'POST',
          body: JSON.stringify({ ...body, apiBase: context.base }),
        },
        context,
      )
      const expected = apiUrl(`/api/capture/${result.id}/`, context),
        url = new URL(result.url, expected)
      if (
        !/^[A-Za-z0-9_-]{43}$/.test(result.id) ||
        url.origin !== expected.origin ||
        !url.pathname.startsWith(expected.pathname) ||
        url.username ||
        url.password ||
        !['http:', 'https:'].includes(url.protocol)
      )
        throw new Error('Invalid preview URL')
      if (!tab.closed) tab.location.replace(url.href)
    } catch {
      tab.close()
      if (isCurrentApi(context)) notify.error(t('panels.preview.siteFailed'))
    } finally {
      busy.value = false
    }
  }
  return { busy, open }
}
