// Directories and web addresses that `canvas open` names. Each goes to the browser in control of the
// terminal, and the command is answered once that browser says it received it.
import { randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { sanitizeEditorAuthority, type EditorAuthority } from '../shared/editor-target.ts'
import { editorAuthority } from './connection-command.ts'
import { endWith } from './lines.ts'
import type { Connection } from './model.ts'
import type { Recipient, TerminalChannel } from './terminal-channels.ts'
import type { UrlForwardService } from './url-forward.ts'

export type ReferenceKind = 'directory' | 'url'

interface Reference {
  kind: ReferenceKind
  connectionId: string
  session: string
  channel: TerminalChannel
  /** Answers the command; `reason` is why the browser did not receive it. */
  end(reason?: string): void
}

export class ReferenceService {
  private readonly pending = new Map<string, Reference>()
  private readonly urlForwards
  private readonly authorityOf
  private readonly timeoutMs

  constructor(options: {
    urlForwards: Pick<UrlForwardService, 'open'>
    authorityOf?(connection: Connection): Promise<EditorAuthority>
    timeoutMs?: number
  }) {
    this.urlForwards = options.urlForwards
    this.authorityOf = options.authorityOf ?? editorAuthority
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  async send(
    connection: Connection,
    kind: ReferenceKind,
    target: string,
    command: Duplex,
    { channel, session, isCurrent }: Recipient,
  ): Promise<void> {
    const id = randomBytes(32).toString('base64url')
    const lost = () => end('not-attached')
    const end = (reason?: string) => {
      if (!this.pending.delete(id)) return
      clearTimeout(timer)
      channel.off('close', lost)
      endWith(command, { ok: !reason, reason })
    }
    const timer = setTimeout(() => end('not-started'), this.timeoutMs)
    timer.unref()
    this.pending.set(id, { kind, connectionId: connection.id, session, channel, end })
    channel.once('close', lost)
    command.once('close', lost)
    // The command says nothing more.
    command.once('data', () => end('invalid-directory'))
    command.resume()
    try {
      const message =
        kind === 'directory'
          ? {
              type: 'open-directory',
              path: target,
              authority: sanitizeEditorAuthority(await this.authorityOf(connection)),
            }
          : { type: 'open-url', ...this.urlForwards.open(connection, target, session) }
      if (!this.pending.has(id)) return
      if (isCurrent()) channel.send({ ...message, id })
      else lost()
    } catch {
      end(kind === 'url' ? 'url-unavailable' : 'editor-unavailable')
    }
  }

  /** The browser received it; false when it was not sent to that browser, or is answered already. */
  received(kind: ReferenceKind, id: string, channel: TerminalChannel, session: string): boolean {
    const reference = this.pending.get(id)
    if (
      reference?.kind !== kind ||
      reference.channel !== channel ||
      reference.session !== session ||
      channel.readyState !== 1
    )
      return false
    reference.end()
    return true
  }

  closeConnection(connectionId: string) {
    for (const reference of this.pending.values())
      if (reference.connectionId === connectionId) reference.end('not-attached')
  }

  close() {
    for (const reference of this.pending.values()) reference.end('not-attached')
  }
}
