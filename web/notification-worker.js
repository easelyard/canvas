self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data
  if (data?.type !== 'canvas-notification' || typeof data.url !== 'string') return
  let url
  try {
    url = new URL(data.url)
    if (url.origin !== self.location.origin) return
  } catch {
    return
  }
  event.notification.close()
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      // Canvas addresses are `#/i/<instance>/<canvas>`; reuse a tab already on that instance.
      const instance = (address) => address.hash.match(/^#\/i\/([^/?]+)/)?.[1]
      const app = windows.filter((client) => new URL(client.url).pathname === url.pathname)
      const client = app.find((client) => instance(new URL(client.url)) === instance(url))
      if (client) {
        await client.focus()
        client.postMessage({ ...data, type: 'canvas:notification-open' })
        return
      }
      // Canvas keeps one window: one on another instance goes to this one rather than a second
      // window opening beside it. Only with none open does a window open.
      const other = app[0]
      if (other) {
        await other.focus()
        await other.navigate(url.href)
      } else await self.clients.openWindow(url.href)
    })(),
  )
})
