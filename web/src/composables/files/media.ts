import { computed, onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { mediaPath } from '../../../../shared/blob-url.ts'
import { api, apiContext, apiRevision, apiUrl, isCurrentApi } from '../../api/api.ts'

export async function mediaTicket(
  path: string,
  download = false,
  context = apiContext(),
  signal?: AbortSignal,
) {
  const resource = apiUrl(path, context)
  const root = new URL(context.base)
  const original = `/${resource.pathname.slice(root.pathname.length)}`
  if (resource.search || !mediaPath.test(original)) throw new Error('Invalid Canvas media path')
  const ticket = await api<{ url: string; expiresAt: number }>(
    '/api/media-tickets',
    {
      method: 'POST',
      body: JSON.stringify({ path: original, download }),
      signal,
    },
    context,
  )
  const url = apiUrl(ticket.url, context)
  if (
    !url.pathname.startsWith(`${root.pathname}api/media/`) ||
    url.search ||
    !Number.isFinite(ticket.expiresAt)
  )
    throw new Error('Invalid Canvas media ticket')
  return { url: url.href, expiresAt: ticket.expiresAt }
}

/** Mounted previews renew their scoped URL without retaining the account token in DOM. */
export function useMediaUrl(path: MaybeRefOrGetter<string | undefined>) {
  const url = ref(''),
    error = ref<unknown>()
  let request: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined
  let serial = 0
  let retried = false
  let renewing = false
  async function renew() {
    request?.abort()
    clearTimeout(timer)
    error.value = undefined
    const value = toValue(path),
      current = ++serial,
      context = apiContext()
    if (!value || !context.token) {
      renewing = false
      url.value = ''
      return
    }
    renewing = true
    const controller = (request = new AbortController())
    try {
      const ticket = await mediaTicket(value, false, context, controller.signal)
      if (current !== serial || !isCurrentApi(context)) return
      url.value = ticket.url
      timer = setTimeout(() => void renew(), Math.max(1000, ticket.expiresAt - Date.now() - 30_000))
    } catch (reason) {
      if (current === serial && isCurrentApi(context) && !controller.signal.aborted)
        error.value = reason
    } finally {
      if (current === serial) renewing = false
    }
  }
  function retry() {
    retried = false
    return renew()
  }
  /**
   * A ticket lives ten minutes and the URL is the whole grant, so a mounted element that fails
   * against an aged or restarted server ticket earns one fresh ticket before giving up.
   */
  function retryOnce() {
    if (!toValue(path) || !apiContext().token) return false
    if (renewing) return true
    if (retried) return false
    retried = true
    url.value = ''
    void renew()
    return true
  }
  watch(
    [() => toValue(path), apiRevision],
    () => {
      retried = false
      url.value = ''
      void renew()
    },
    { immediate: true },
  )
  onBeforeUnmount(() => {
    serial++
    request?.abort()
    clearTimeout(timer)
  })
  return { url: computed(() => url.value), error, retry, retryOnce }
}

export async function downloadMedia(path: string, filename: string) {
  const context = apiContext(),
    ticket = await mediaTicket(path, true, context)
  if (!isCurrentApi(context)) return
  const anchor = document.createElement('a')
  anchor.href = ticket.url
  anchor.download = filename
  anchor.hidden = true
  anchor.referrerPolicy = 'no-referrer'
  ;(document.fullscreenElement || document.body).append(anchor)
  anchor.click()
  anchor.remove()
}
