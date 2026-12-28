interface EventState {
  event: string
  data: string[]
}

/** Take one line of a server-sent event stream. */
function readEventLine(
  state: EventState,
  line: string,
  receive: (event: string, data: string) => void,
) {
  if (!line) {
    if (state.data.length) receive(state.event || 'message', state.data.join('\n'))
    state.event = ''
    state.data = []
  } else if (line.startsWith('event:')) state.event = line.slice(6).trimStart()
  else if (line.startsWith('data:')) state.data.push(line.slice(5).replace(/^ /, ''))
}

export async function readStateEvents(
  stream: ReadableStream<Uint8Array>,
  receive: (event: string, data: string) => void,
  /** Bytes arrived, if only a keepalive. */
  alive: () => void = () => {},
) {
  const reader = stream.getReader(),
    decoder = new TextDecoder()
  const state: EventState = { event: '', data: [] }
  let buffer = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      alive()
      buffer += decoder.decode(chunk.value, { stream: true })
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '')
        buffer = buffer.slice(end + 1)
        readEventLine(state, line, receive)
      }
      if (buffer.length > 8 * 1024 * 1024) throw new Error('State stream frame is too large')
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
