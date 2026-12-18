import type { DeviceView } from '../shared/presence.ts'

/** Ephemeral browser views only. Never write a heartbeat to the workspace database. */
export class Presence {
  private readonly views = new Map<string, { view: DeviceView; expires: number; session: string }>()
  update(session: string, view: DeviceView) {
    this.views.delete(view.id)
    this.views.set(view.id, { view, expires: Date.now() + 30_000, session })
    if (this.views.size > 32) this.views.delete(this.views.keys().next().value!)
  }
  remove(session: string, tab?: string) {
    for (const [id, item] of this.views)
      if (item.session === session && (!tab || item.view.tab === tab)) this.views.delete(id)
  }
  list() {
    const result: DeviceView[] = []
    for (const [id, item] of this.views)
      if (item.expires <= Date.now()) this.views.delete(id)
      else result.push(item.view)
    return result
  }
}
