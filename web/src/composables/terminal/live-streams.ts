import { onScopeDispose, ref, watch } from 'vue'
import type { LiveStreamSummary } from '../../../../shared/live.ts'

/** The choice that makes a stream of its own. */
export const newStream = 'new'
const typingPause = 250

/**
 * The streams of `server` whose id starts with what is typed, and the one chosen. Another server
 * starts over; without one there is nothing to list. `refused` takes over a failure that a
 * rejected credential explains, and returns whether it did.
 */
export function useLiveStreams(
  server: () => string,
  list: (
    server: string,
    prefix: string,
    signal: AbortSignal,
  ) => Promise<{ streams: LiveStreamSummary[] }>,
  refused: (reason: unknown) => boolean,
) {
  const streams = ref<LiveStreamSummary[]>([])
  const streamId = ref(newStream)
  const term = ref('')
  const searching = ref(false)
  const failed = ref(false)
  let request: AbortController | undefined
  let pause: ReturnType<typeof setTimeout> | undefined

  function stop() {
    clearTimeout(pause)
    request?.abort()
    searching.value = false
    failed.value = false
  }
  async function load() {
    stop()
    const { signal } = (request = new AbortController())
    searching.value = true
    try {
      const result = await list(server(), term.value, signal)
      if (!signal.aborted) streams.value = result.streams
    } catch (reason) {
      if (signal.aborted) return
      streams.value = []
      failed.value = !refused(reason)
    } finally {
      if (!signal.aborted) searching.value = false
    }
  }
  function search(value: string) {
    if (value === term.value) return
    stop()
    term.value = value
    searching.value = true
    pause = setTimeout(load, typingPause)
  }

  watch(
    server,
    (id) => {
      stop()
      streams.value = []
      streamId.value = newStream
      term.value = ''
      if (id) void load()
    },
    { immediate: true },
  )
  onScopeDispose(stop)
  return { streams, streamId, term, searching, failed, search, load }
}
