/** Checking never activates a waiting worker or reloads the current page. */
export async function checkPwaRegistration(
  registration: Pick<ServiceWorkerRegistration, 'update' | 'installing' | 'waiting'>,
): Promise<boolean> {
  if (!registration.waiting && !registration.installing) await registration.update()
  const worker = registration.installing
  if (worker)
    await new Promise<void>((resolve, reject) => {
      const changed = () => {
        if (worker.state === 'parsed' || worker.state === 'installing') return
        worker.removeEventListener('statechange', changed)
        if (worker.state === 'redundant') reject(new Error('Service worker installation failed'))
        else resolve()
      }
      worker.addEventListener('statechange', changed)
      changed()
    })
  return !!registration.waiting
}

/** A worker activated in another tab must never reload this tab's terminals. */
export function pwaUpdateActions(options: {
  waiting(): boolean
  activate(): Promise<void>
  reload(): void
  notify(): void
}) {
  let requested = false
  return {
    async apply() {
      requested = true
      try {
        if (options.waiting()) await options.activate()
        else options.reload()
      } catch (error) {
        requested = false
        throw error
      }
    },
    activated() {
      if (requested) options.reload()
      else options.notify()
    },
  }
}

/** The Launch Handler API: the installed app receives each launch the manifest focuses on it. */
export interface LaunchQueue {
  setConsumer(consumer: (params: { targetURL?: string }) => void): void
}
/**
 * A launch the manifest focuses on this window (`launch_handler`) arrives here instead of in a new
 * window. A plain launch only brings the window forward; one that names a place in Canvas (its
 * fragment) goes there, without reloading what the window holds.
 */
export function followLaunches(
  navigate: (path: string) => void,
  queue = (globalThis as { launchQueue?: LaunchQueue }).launchQueue,
  here: () => Pick<Location, 'origin' | 'pathname' | 'hash'> = () => location,
) {
  queue?.setConsumer(({ targetURL }) => {
    if (!targetURL) return
    let target: URL
    try {
      target = new URL(targetURL)
    } catch {
      return
    }
    // Only this app's own page, and only when it names somewhere other than where it is.
    const current = here()
    if (target.origin !== current.origin || target.pathname !== current.pathname) return
    if (target.hash.length > 2 && target.hash !== current.hash) navigate(target.hash.slice(1))
  })
}
