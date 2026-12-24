import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { DeviceHistory, DeviceSummary } from '../../../../shared/presence.ts'
import { api, apiContext, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { confirmAction } from '../dialogs.ts'

export function removeSignedOut(device?: DeviceSummary) {
  const context = apiContext()
  void confirmAction({
    title: t(device ? 'devices.forget' : 'devices.clear'),
    description: device
      ? t('devices.forgetBody', { name: device.name })
      : t('devices.clearSignedOutBody'),
    button: t(device ? 'devices.forget' : 'devices.clear'),
    danger: true,
    submit: () =>
      api(
        '/api/devices/signed-out' + (device ? '?id=' + segment(device.id) : ''),
        { method: 'DELETE' },
        context,
      ),
  })
}

/** Read only an open detail page. A new target refreshes its head, not every page already read. */
export function useDeviceHistory(device: () => DeviceSummary) {
  const path = `/api/devices/${segment(device().id)}/history`
  const history = shallowRef<DeviceHistory>({ items: [] })
  const pending = ref(false)
  const failure = shallowRef<unknown>()
  const latest = computed(() => device().recent[0])
  const oldest = computed(() => device().oldestId)
  let request: AbortController | undefined
  let retryBefore: number | undefined
  onScopeDispose(() => request?.abort())

  async function read(before?: number) {
    request?.abort()
    const { signal } = (request = new AbortController())
    pending.value = true
    failure.value = undefined
    retryBefore = before
    try {
      const page = await api<DeviceHistory>(before ? `${path}?before=${before}` : path, { signal })
      if (signal.aborted) return
      const previous = history.value
      if (before) history.value = { items: [...previous.items, ...page.items], next: page.next }
      else {
        // Keep older pages only if the two reads overlap. A long disconnect may leave a gap.
        const at = previous.items.findIndex((row) => row.id === page.next)
        history.value =
          at < 0
            ? page
            : { items: [...page.items, ...previous.items.slice(at + 1)], next: previous.next }
      }
    } catch (error) {
      if (!signal.aborted) failure.value = error
    } finally {
      if (!signal.aborted) pending.value = false
    }
  }
  watch(
    () => latest.value?.id,
    (id) => {
      if (id) void read()
      else {
        request?.abort()
        history.value = { items: [] }
        pending.value = false
        failure.value = undefined
      }
    },
    { immediate: true },
  )
  // Repeated interactions update the same target. The summary covers its whole time window;
  // the first row of the raw log still has its own start time.
  const rows = computed(() => {
    const items = history.value.items.filter((row) => row.id >= (oldest.value ?? 0))
    const head = latest.value
    if (head && head.id === items[0]?.id && head.activeAt > items[0].activeAt)
      items[0] = { ...head, startedAt: items[0].startedAt }
    return items
  })
  const next = computed(() =>
    (history.value.next ?? 0) > (oldest.value ?? 0) ? history.value.next : undefined,
  )
  return {
    rows,
    pending,
    failure,
    next,
    loadMore: () => read(next.value),
    retry: () => read(retryBefore),
  }
}
