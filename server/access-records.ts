// Who may use this Canvas: browser sessions, the tokens and pairing codes of its machines, and the
// personal access tokens that only read.
import { hash, randomBytes } from 'node:crypto'
import type { AccessToken, AccessTokenDays } from '../shared/access-tokens.ts'
import { newId, randomDigits } from '../shared/ids.ts'
import type { Connection } from './model.ts'
import type { Store } from './state.ts'

export const ACCESS_SCHEMA = [
  // A session's id is its token's hash: a copy of the database signs nobody in.
  'CREATE TABLE sessions (id TEXT PRIMARY KEY, device_id TEXT NOT NULL UNIQUE, expires INTEGER)',
  'CREATE TABLE connection_tokens (connection_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE)',
  'CREATE TABLE pairing_codes (connection_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL)',
  'CREATE TABLE access_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER, used_at INTEGER)',
]

const DAY_MS = 86_400_000
const SESSION_MS = 7 * DAY_MS
const PAIRING_MS = 10 * 60_000
const newCredential = () => randomBytes(32).toString('base64url')
const credentialHash = (value: string) => hash('sha256', value)
/** A secret has two letters after `cv` where an id has one; 32 digits are 160 bits. */
const newAccessToken = () => 'cvpt_' + randomDigits(randomBytes(32))
/** How often a token in use is written down as used. */
const USED_MS = 60_000

export class AccessRecords {
  private readonly store

  constructor(store: Store) {
    this.store = store
  }

  private get db() {
    return this.store.db
  }

  // The browser retains a private per-instance key across sign-outs. Only the public
  // device id derived from it leaves the login endpoint. It grants no access.
  addSession(token: string, key = newCredential()) {
    const deviceId = newId('device', hash('sha256', key, 'buffer'))
    const now = Date.now()
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(now)
    this.db
      .prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?)')
      .run(credentialHash(token), deviceId, now + SESSION_MS)
    this.store.emit('sessions')
    return deviceId
  }

  sessionDevice(token: string) {
    const row = this.db
      .prepare('SELECT device_id FROM sessions WHERE id=? AND expires>?')
      .get(credentialHash(token), Date.now())
    return row && String(row.device_id)
  }
  hasSession(token: string) {
    return !!this.sessionDevice(token)
  }
  signOutDevice(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE device_id=?').run(id)
    this.store.emit('sessions')
  }

  removeSession(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE id=?').run(credentialHash(token))
    this.store.emit('sessions')
  }

  removeOtherSessions(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE id != ?').run(credentialHash(token))
    this.store.emit('sessions')
  }

  /** Whether a credential may read: a session, or a personal access token, which does no more. */
  mayRead(credential: string) {
    return this.hasSession(credential) || this.useAccessToken(credential)
  }

  private useAccessToken(token: string) {
    const now = Date.now()
    const row = this.db
      .prepare(
        'SELECT id, used_at FROM access_tokens WHERE token_hash=? AND (expires_at IS NULL OR expires_at>?)',
      )
      .get(credentialHash(token), now)
    if (!row) return false
    if (now - Number(row.used_at) >= USED_MS)
      this.db.prepare('UPDATE access_tokens SET used_at=? WHERE id=?').run(now, row.id!)
    return true
  }

  /** Every token, newest first: an expired one stays until its owner deletes it. */
  accessTokens(): AccessToken[] {
    return this.db
      .prepare('SELECT * FROM access_tokens ORDER BY created_at DESC, rowid DESC')
      .all()
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        createdAt: Number(row.created_at),
        expiresAt: row.expires_at === null ? null : Number(row.expires_at),
        usedAt: row.used_at === null ? null : Number(row.used_at),
      }))
  }

  /** Makes a token and returns it: only its hash is kept. */
  addAccessToken(name: string, days: AccessTokenDays) {
    const token = newAccessToken()
    const now = Date.now()
    this.db
      .prepare('INSERT INTO access_tokens VALUES(?,?,?,?,?,NULL)')
      .run(
        newId('accessToken', randomBytes(12)),
        name,
        credentialHash(token),
        now,
        days === null ? null : now + days * DAY_MS,
      )
    return token
  }

  removeAccessToken(id: string) {
    this.db.prepare('DELETE FROM access_tokens WHERE id=?').run(id)
    this.store.emit('sessions')
  }

  issuePairingCode(connectionId: string) {
    const code = newCredential()
    using transaction = this.store.begin()
    this.revokeConnection(connectionId)
    this.db
      .prepare('INSERT INTO pairing_codes VALUES(?,?,?)')
      .run(connectionId, credentialHash(code), Date.now() + PAIRING_MS)
    transaction.commit()
    return code
  }

  redeemPairingCode(code: string, existingId?: string) {
    // Roll back the claim if this machine needs --replace, so the same URL still works.
    using transaction = this.store.begin()
    const row = this.db
      .prepare('DELETE FROM pairing_codes WHERE code_hash=? AND expires>? RETURNING connection_id')
      .get(credentialHash(code), Date.now())
    if (!row) return
    const connection = this.store.get<Connection>('connection', String(row.connection_id))
    if (!this.store.allowedTransports.includes('connect') || connection?.transport !== 'connect')
      return
    if (existingId && existingId !== connection.id) return 'conflict'
    const token = this.issueConnectionToken(connection.id)
    transaction.commit()
    return { connectionId: connection.id, name: connection.name, token }
  }

  issueConnectionToken(connectionId: string): string {
    const token = newCredential()
    this.db
      .prepare('INSERT OR REPLACE INTO connection_tokens VALUES(?,?)')
      .run(connectionId, credentialHash(token))
    return token
  }

  connectionForToken(token: string): Connection | undefined {
    const row = this.db
      .prepare('SELECT connection_id FROM connection_tokens WHERE token_hash=?')
      .get(credentialHash(token))
    const connection = row && this.store.get<Connection>('connection', String(row.connection_id))
    return connection && this.store.allowedTransports.includes(connection.transport)
      ? connection
      : undefined
  }

  /** Forgets a machine's token and any code that would pair another. */
  revokeConnection(connectionId: string) {
    this.db.prepare('DELETE FROM connection_tokens WHERE connection_id=?').run(connectionId)
    this.db.prepare('DELETE FROM pairing_codes WHERE connection_id=?').run(connectionId)
  }
}
