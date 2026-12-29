/** Resolves once a stream can take more, or once it is gone and never will. */
export const writable = (
  stream: NodeJS.EventEmitter & {
    destroyed?: boolean
    closed?: boolean
    writableEnded?: boolean
  },
) => {
  if (stream.destroyed || stream.closed || stream.writableEnded) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      stream.off('drain', done)
      stream.off('close', done)
      stream.off('error', done)
      resolve()
    }
    stream.on('drain', done)
    stream.on('close', done)
    stream.on('error', done)
  })
}
