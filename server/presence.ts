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
  'CREATE TABLE devices (id TEXT PRIMARY KEY, profile TEXT NOT NULL)',
  'CREATE TABLE device_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id), started_at INTEGER NOT NULL, active_at INTEGER NOT NULL, body TEXT NOT NULL)',
  'CREATE INDEX device_activity_latest ON device_activity(device_id, id)',
  'CREATE INDEX device_activity_age ON device_activity(active_at)',
]

interface Stream {
  session: string
  publish(): void
  deviceId?: string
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
    store.on('sessions', () => this.prune())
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
    const id = this.store.access.sessionDevice(session)
    if (!stream || stream.session !== session || !id) return false
    if (sequence && sequence <= stream.sequence) return true
    if (!profile && !stream.deviceId) return false
    if (sequence) stream.sequence = sequence
    if (profile) {
      stream.deviceId = id
      this.saveProfile(id, profile)
    }
    if (view && !this.store.canvases.get(view.canvas.id)) return true
    stream.view = nextView(stream.view, view, interaction)
    if (stream.view && interaction) this.interact(pageKey, stream, id)
    if (report.hidden) stream.view = undefined
    this.changed()
    return true
  }

  private saveProfile(id: string, profile: DeviceProfile) {
    const result = this.db
      .prepare(
        'INSERT INTO devices VALUES(?,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile WHERE devices.profile<>excluded.profile',
      )
      .run(id, JSON.stringify(profile))
    if (result.changes) this.saved = undefined
  }

  private interact(pageKey: string, stream: Stream, id: string) {
    // Break ties when two streams are active in the same millisecond.
    this.streams.delete(pageKey)
    this.streams.set(pageKey, stream)
    const settings = this.store.settings().devices
    if (settings.historyHours) this.record(id, stream.view!, settings)
  }

  private record(id: string, view: DeviceView, settings: DeviceSettings) {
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
    this.db
      .prepare('DELETE FROM device_activity WHERE active_at<=?')
      .run(ttl ? now - ttl : Number.MAX_SAFE_INTEGER)
    this.db
      .prepare(
        'DELETE FROM device_activity WHERE id IN (SELECT id FROM device_activity ORDER BY active_at DESC,id DESC LIMIT -1 OFFSET ?)',
      )
      .run(historyRows)
    this.db
      .prepare(
        'DELETE FROM devices WHERE NOT EXISTS (SELECT 1 FROM device_activity WHERE device_id=devices.id) AND NOT EXISTS (SELECT 1 FROM sessions WHERE device_id=devices.id AND expires>?)',
      )
      .run(now)
    this.saved = undefined
    this.changed()
    clearTimeout(this.expiry)
    const oldest = this.db.prepare('SELECT MIN(active_at) AS at FROM device_activity').get()!.at
    const nextSignOut = this.db
      .prepare('SELECT MIN(expires) AS at FROM sessions WHERE expires>?')
      .get(now)!.at
    this.expiresAt = Math.min(
      oldest === null ? Infinity : Number(oldest) + ttl,
      Number(nextSignOut ?? Infinity),
    )
    if (this.expiresAt !== Infinity)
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
    this.prune()
  }

  /** Resolve sign-in status at deletion time, even if a listed device signed in again. */
  clear(target: string | { signedOut: true; id?: string }) {
    using transaction = this.store.begin()
    if (typeof target === 'string')
      this.db.prepare('DELETE FROM device_activity WHERE device_id=?').run(target)
    else
      this.db
        .prepare(
          'DELETE FROM device_activity WHERE (? IS NULL OR device_id=?) AND device_id NOT IN (SELECT device_id FROM sessions WHERE expires>?)',
        )
        .run(target.id ?? null, target.id ?? null, Date.now())
    this.prune()
    transaction.commit()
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
        `SELECT COALESCE(devices.id, s.device_id) AS id, devices.profile, s.device_id IS NOT NULL AS signed_in,
         (SELECT MIN(id) FROM device_activity WHERE device_id=devices.id) AS oldest
         FROM devices FULL JOIN (SELECT device_id FROM sessions WHERE expires>?) s ON s.device_id=devices.id`,
      )
      .all(Date.now())) {
      const id = String(row.id)
      const profile: DeviceProfile = row.profile
        ? JSON.parse(String(row.profile))
        : { name: id, avatar: '', color: '#94a3b8' }
      saved.push({
        ...profile,
        id,
        signedIn: !!row.signed_in,
        views: [],
        recent: this.recent(id),
        positions: this.db
          .prepare(
            "SELECT body FROM device_activity WHERE id IN (SELECT MAX(id) FROM device_activity WHERE device_id=? GROUP BY json_extract(body,'$.canvas.id'))",
          )
          .all(id)
          .map((row) => JSON.parse(String(row.body)) as DeviceView),
        oldestId: row.oldest === null ? undefined : Number(row.oldest),
      })
    }
    return saved
  }

  list(): DeviceSummary[] {
    if (Date.now() >= this.expiresAt) this.prune()
    const devices = new Map<string, DeviceSummary>()
    this.saved ??= this.retained()
    for (const device of this.saved) devices.set(device.id, { ...device, views: [] })
    mergeViews(devices, this.streams.values())
    for (const device of devices.values()) device.views.sort((a, b) => b.activeAt - a.activeAt)
    return [...devices.values()]
  }
}

function nextView(
  previous: DeviceView | undefined,
  view: DeviceView | undefined,
  interaction: DeviceReport['interaction'],
) {
  if (!view) return undefined
  const activeAt = interaction
    ? Date.now()
    : previous?.canvas.id === view.canvas.id
      ? (previous?.activeAt ?? 0)
      : 0
  return { ...view, activeAt }
}

function mergeViews(devices: Map<string, DeviceSummary>, streams: Iterable<Stream>) {
  for (const { deviceId, view } of streams) {
    if (!deviceId || !view) continue
    const device = devices.get(deviceId)
    if (!device?.signedIn) continue
    const index = device.views.findIndex((other) => other.canvas.id === view.canvas.id)
    if (index < 0) device.views.push(view)
    else if (view.activeAt >= device.views[index]!.activeAt) device.views[index] = view
  }
}
