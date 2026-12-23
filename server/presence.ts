import { randomUUID } from 'node:crypto'
import {
  DEVICE_QUIET_MS,
  type DeviceActivity,
  type DeviceHistory,
  type DeviceProfile,
  type DeviceReport,
  type DeviceSummary,
  type DeviceView,
} from '../shared/presence.ts'
import type { DeviceSettings } from '../shared/settings.ts'
import type { Store } from './state.ts'

export const DEVICE_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, profile TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS device_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id), started_at INTEGER NOT NULL, active_at INTEGER NOT NULL, body TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS device_activity_latest ON device_activity(device_id, id)',
  'CREATE INDEX IF NOT EXISTS device_activity_age ON device_activity(active_at)',
]

interface Stream {
  session: string
  publish(): void
  profile?: DeviceProfile
  view?: DeviceView
  sequence: number
}
const activity = (row: Record<string, unknown>): DeviceActivity => ({
  ...JSON.parse(String(row.body)),
  id: Number(row.id),
  startedAt: Number(row.started_at),
})

/** Streams own visible views. Only explicit interactions leave a record after a stream closes. */
export class Presence {
  private readonly streams = new Map<string, Stream>()
  private readonly store
  private expiry?: ReturnType<typeof setTimeout>
  private expiresAt = Infinity
  private pending = false
  /** Panning and resizing a live view never re-read the timeline. */
  private saved?: DeviceSummary[]

  constructor(store: Store) {
    this.store = store
    this.prune()
  }

  private get db() {
    return this.store.db
  }

  open(session: string, publish: () => void) {
    const pageKey = randomUUID()
    const stream: Stream = { session, publish, sequence: 0 }
    this.streams.set(pageKey, stream)
    return {
      pageKey,
      [Symbol.dispose]: () => {
        if (this.streams.delete(pageKey) && stream.view) this.changed()
      },
    }
  }

  close() {
    clearTimeout(this.expiry)
    this.streams.clear()
  }

  private changed() {
    if (this.pending || !this.streams.size) return
    this.pending = true
    queueMicrotask(() => {
      this.pending = false
      for (const stream of this.streams.values()) stream.publish()
    })
  }

  update(session: string, report: DeviceReport) {
    const { pageKey, profile, sequence, view, interaction } = report
    const stream = this.streams.get(pageKey)
    if (!stream || stream.session !== session || !this.store.access.hasSession(session))
      return false
    if (sequence && sequence <= stream.sequence) return true
    const device = profile ?? stream.profile
    if (!device) return false
    if (sequence) stream.sequence = sequence
    if (profile) {
      if (stream.profile?.id !== profile.id) stream.view = undefined
      stream.profile = profile
      for (const peer of this.streams.values())
        if (peer.profile?.id === device.id) peer.profile = device
      const encoded = JSON.stringify(profile)
      const result = this.db
        .prepare('UPDATE devices SET profile=? WHERE id=? AND profile<>?')
        .run(encoded, device.id, encoded)
      if (result.changes) this.saved = undefined
    }
    if (view && !this.store.get('canvas', view.canvas.id)) return true
    const activeAt = interaction
      ? Date.now()
      : stream.view?.canvas.id === view?.canvas.id
        ? (stream.view?.activeAt ?? 0)
        : 0
    stream.view = view ? { ...view, activeAt } : undefined
    if (stream.view && interaction) {
      // Break ties when two streams are active in the same millisecond.
      this.streams.delete(pageKey)
      this.streams.set(pageKey, stream)
      const settings = this.store.settings().devices
      if (settings.historyHours) this.record(device, stream.view, settings)
    }
    if (report.hidden) stream.view = undefined
    this.changed()
    return true
  }

  private record(profile: DeviceProfile, view: DeviceView, settings: DeviceSettings) {
    const { id } = profile
    const latest = this.db
      .prepare('SELECT * FROM device_activity WHERE device_id=? ORDER BY id DESC LIMIT 1')
      .get(id)
    const previous = latest && activity(latest)
    this.saved = undefined
    if (
      previous &&
      previous.activeAt >= view.activeAt - DEVICE_QUIET_MS &&
      previous.canvas.id === view.canvas.id &&
      previous.card?.id === view.card?.id
    ) {
      this.db
        .prepare('UPDATE device_activity SET active_at=?, body=? WHERE id=?')
        .run(view.activeAt, JSON.stringify(view), previous.id)
    } else {
      using transaction = this.store.begin()
      if (!previous)
        this.db
          .prepare('INSERT OR IGNORE INTO devices VALUES(?,?)')
          .run(id, JSON.stringify(profile))
      this.db
        .prepare('INSERT INTO device_activity(device_id,started_at,active_at,body) VALUES(?,?,?,?)')
        .run(id, view.activeAt, view.activeAt, JSON.stringify(view))
      this.prune(settings)
      transaction.commit()
    }
  }

  /** Limits apply to the whole instance. Schedule the oldest row even if everyone leaves. */
  prune({ historyHours, historyRows } = this.store.settings().devices) {
    const ttl = historyHours * 3_600_000
    const now = Date.now()
    const expired = this.db
      .prepare('DELETE FROM device_activity WHERE active_at<=?')
      .run(ttl ? now - ttl : Number.MAX_SAFE_INTEGER)
    const excess = this.db
      .prepare(
        'DELETE FROM device_activity WHERE id IN (SELECT id FROM device_activity ORDER BY active_at DESC,id DESC LIMIT -1 OFFSET ?)',
      )
      .run(historyRows)
    this.db.exec(
      'DELETE FROM devices WHERE NOT EXISTS (SELECT 1 FROM device_activity WHERE device_id=devices.id)',
    )
    if (expired.changes || excess.changes) {
      this.saved = undefined
      this.changed()
    }
    clearTimeout(this.expiry)
    const oldest = this.db.prepare('SELECT MIN(active_at) AS at FROM device_activity').get()!.at
    this.expiresAt = oldest === null ? Infinity : Number(oldest) + ttl
    if (oldest !== null)
      this.expiry = setTimeout(
        () => this.prune(),
        Math.min(this.expiresAt - now, 2_147_483_647),
      ).unref()
  }

  forgetCanvas(canvas: string) {
    this.db
      .prepare("DELETE FROM device_activity WHERE json_extract(body,'$.canvas.id')=?")
      .run(canvas)
    for (const stream of this.streams.values())
      if (stream.view?.canvas.id === canvas) stream.view = undefined
    this.saved = undefined
    this.prune()
    this.changed()
  }

  clear(id: string) {
    using transaction = this.store.begin()
    this.db.prepare('DELETE FROM device_activity WHERE device_id=?').run(id)
    this.prune()
    transaction.commit()
    this.saved = undefined
    this.changed()
  }

  history(id: string, before = Number.MAX_SAFE_INTEGER, limit = 100): DeviceHistory {
    if (Date.now() >= this.expiresAt) this.prune()
    const items = this.db
      .prepare('SELECT * FROM device_activity WHERE device_id=? AND id<? ORDER BY id DESC LIMIT ?')
      .all(id, before, limit + 1)
      .map(activity)
    if (items.length <= limit) return { items }
    items.pop()
    return { items, next: items.at(-1)!.id }
  }

  /** Each time window remembers its last target, even if several were used in quick succession. */
  private recent(id: string) {
    const windows: DeviceActivity[] = []
    for (const row of this.db
      .prepare('SELECT * FROM device_activity WHERE device_id=? ORDER BY id DESC')
      .iterate(id)) {
      const last = windows.at(-1)
      if (last && last.startedAt - Number(row.active_at) <= DEVICE_QUIET_MS)
        last.startedAt = Number(row.started_at)
      else if (windows.length === 3) break
      else windows.push(activity(row))
    }
    return windows
  }

  private retained() {
    const saved: DeviceSummary[] = []
    for (const row of this.db
      .prepare(
        'SELECT profile,(SELECT MIN(id) FROM device_activity WHERE device_id=devices.id) AS oldest FROM devices',
      )
      .all()) {
      const profile = JSON.parse(String(row.profile)) as DeviceProfile
      saved.push({
        ...profile,
        views: [],
        recent: this.recent(profile.id),
        positions: this.db
          .prepare(
            "SELECT body FROM device_activity WHERE id IN (SELECT MAX(id) FROM device_activity WHERE device_id=? GROUP BY json_extract(body,'$.canvas.id'))",
          )
          .all(profile.id)
          .map((row) => JSON.parse(String(row.body)) as DeviceView),
        oldestId: Number(row.oldest),
      })
    }
    return saved
  }

  list(): DeviceSummary[] {
    if (Date.now() >= this.expiresAt) this.prune()
    const devices = new Map<string, DeviceSummary>()
    this.saved ??= this.retained()
    for (const device of this.saved) devices.set(device.id, { ...device, views: [] })
    for (const { profile, view } of this.streams.values()) {
      if (!profile || !view) continue
      const device: DeviceSummary = devices.get(profile.id) ?? {
        ...profile,
        views: [],
        recent: [],
        positions: [],
      }
      const index = device.views.findIndex((other) => other.canvas.id === view.canvas.id)
      if (index < 0) device.views.push(view)
      else if (view.activeAt >= device.views[index]!.activeAt) device.views[index] = view
      devices.set(profile.id, device)
    }
    for (const device of devices.values()) device.views.sort((a, b) => b.activeAt - a.activeAt)
    return [...devices.values()]
  }
}
