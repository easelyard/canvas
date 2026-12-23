// Who may use this Canvas: browser sessions, and the tokens and pairing codes of its machines.
import { hash, randomBytes } from 'node:crypto'
import type { Connection } from './model.ts'
import type { Store } from './state.ts'

export const ACCESS_SCHEMA = [
  // A session's id is its token's hash: a copy of the database signs nobody in.
  'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER)',
  'CREATE TABLE IF NOT EXISTS connection_tokens (connection_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE)',
  'CREATE TABLE IF NOT EXISTS pairing_codes (connection_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL)',
]

const SESSION_MS = 7 * 86_400_000
const PAIRING_MS = 10 * 60_000
const newCredential = () => randomBytes(32).toString('base64url')
const credentialHash = (value: string) => hash('sha256', value)

export class AccessRecords {
  private readonly store

  constructor(store: Store) {
    this.store = store
  }

  private get db() {
    return this.store.db
  }

  addSession(token: string) {
    const now = Date.now()
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(now)
    this.db.prepare('INSERT INTO sessions VALUES(?,?)').run(credentialHash(token), now + SESSION_MS)
  }

  hasSession(token: string) {
    return !!this.db
      .prepare('SELECT 1 FROM sessions WHERE id=? AND expires>?')
      .get(credentialHash(token), Date.now())
  }

  removeSession(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE id=?').run(credentialHash(token))
    this.store.emit('sessions')
  }

  removeOtherSessions(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE id != ?').run(credentialHash(token))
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
    if (connection?.transport !== 'connect') return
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
    return row ? this.store.get<Connection>('connection', String(row.connection_id)) : undefined
  }

  /** Forgets a machine's token and any code that would pair another. */
  revokeConnection(connectionId: string) {
    this.db.prepare('DELETE FROM connection_tokens WHERE connection_id=?').run(connectionId)
    this.db.prepare('DELETE FROM pairing_codes WHERE connection_id=?').run(connectionId)
  }
}
