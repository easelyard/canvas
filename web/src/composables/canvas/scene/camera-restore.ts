import { watch } from 'vue'

/** An empty graph settles a route request only once every runtime has reported. */
export function emptyGraphRestoreAction(discovered: boolean): 'settle' | 'defer' {
  return discovered ? 'settle' : 'defer'
}

/**
 * Trigger camera restoration when topology becomes ready, and settle truly-empty canvases
 * once discovery completes if the initial route request is still pending.
 */
export function watchCameraDiscovery(options: {
  topologyLoaded(): boolean
  discovered(): boolean
  hasRequest(): boolean
  restoring(): boolean
  restore(): void
}) {
  watch(options.topologyLoaded, (loaded) => {
    if (loaded) options.restore()
  })
  watch(options.discovered, (discovered) => {
    if (discovered && options.hasRequest() && !options.restoring()) options.restore()
  })
}
