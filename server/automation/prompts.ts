// Questions waiting for a person. Every browser with Automation on shows them; the first answer
// settles each, and no answer before its deadline denies it.
import { randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type {
  AutomationAccess,
  AutomationAnswer,
  AutomationLogTarget,
  AutomationPrompt,
  OperationPrompt,
} from '../../shared/automation.ts'
import type { TerminalRef } from '../../shared/ids.ts'
import { jsonLine } from '../lines.ts'
import type { Store } from '../state.ts'
import type { AutomationRecords, AutomationSession } from './records.ts'

interface Pending {
  key: string
  prompt: AutomationPrompt
  target?: AutomationLogTarget
  /** The person's answer; no answer in time, or nobody waiting any more, denies. */
  answered: Promise<AutomationAnswer>
  settle(answer: AutomationAnswer): void
  waiters: number
  /** "Only this time" allows one request; it was taken by one of those waiting. */
  onceTaken?: boolean
  timer: ReturnType<typeof setTimeout>
}

export class Prompts {
  private readonly store: Store
  private readonly records: AutomationRecords
  private readonly pending = new Map<string, Pending>()

  constructor(store: Store) {
    this.store = store
    this.records = store.automation
  }

  list(): AutomationPrompt[] {
    return Array.from(this.pending.values(), (item) => item.prompt)
  }
  /** Whether a question of the session waits for a person. */
  waiting(sessionId: string): boolean {
    return this.pending.values().some(({ prompt }) => prompt.sessionId === sessionId)
  }

  /**
   * Asks every browser. The same question from the same session waits for the same answer; no
   * answer in time denies as expired, and a question nobody waits for any more is dropped.
   */
  async ask(
    session: AutomationSession,
    subject: TerminalRef | OperationPrompt,
    access: AutomationAccess,
    socket: Duplex,
    signal: AbortSignal,
    target?: AutomationLogTarget,
  ): Promise<AutomationAnswer> {
    const key = JSON.stringify([session.id, subject, access])
    const asked = this.pending.get(key) ?? this.open(key, session, subject, access, target)
    asked.waiters++
    const leave = () => {
      if (--asked.waiters === 0) this.settle(asked, 'deny')
    }
    // A request nobody waits for any more (its CLI gone, its session ended) leaves the question,
    // and takes no answer from those still waiting.
    if (signal.aborted) {
      leave()
      return 'deny'
    }
    socket.write(jsonLine({ state: 'asking', expiresAt: asked.prompt.expiresAt }))
    signal.addEventListener('abort', leave, { once: true })
    const answer = await asked.answered.finally(() => signal.removeEventListener('abort', leave))
    if (signal.aborted) return 'deny'
    if (answer !== 'once') return answer
    // "Only this time" allows one request; any other that waited on the same question asks again.
    if (!asked.onceTaken) {
      asked.onceTaken = true
      return 'once'
    }
    return this.ask(this.records.require(session.id), subject, access, socket, signal, target)
  }

  private open(
    key: string,
    session: AutomationSession,
    subject: TerminalRef | OperationPrompt,
    access: AutomationAccess,
    target?: AutomationLogTarget,
  ): Pending {
    const promptMs = this.store.settings().automation.promptSeconds * 1000
    const { promise: answered, resolve: settle } = Promise.withResolvers<AutomationAnswer>()
    const askedAt = Date.now()
    const pending: Pending = {
      key,
      prompt: {
        id: randomUUID(),
        sessionId: session.id,
        name: session.name,
        origin: {
          connectionId: session.connectionId,
          ...(session.runtimeId ? { runtimeId: session.runtimeId } : {}),
          ...(session.terminalId ? { terminalId: session.terminalId } : {}),
        },
        ...subject,
        access,
        askedAt,
        expiresAt: askedAt + promptMs,
      },
      target,
      answered,
      settle,
      waiters: 0,
      timer: setTimeout(() => {
        const current = this.records.session(session.id)
        if (current) this.log(current, pending, 'expired')
        this.settle(pending, 'expired')
      }, promptMs),
    }
    pending.timer.unref()
    this.pending.set(key, pending)
    this.publish()
    return pending
  }

  /** A person's answer to a prompt; false when it is gone or the answer cannot apply to it. */
  answer(id: string, answer: AutomationAnswer): boolean {
    const pending = this.pending.values().find((item) => item.prompt.id === id)
    if (!pending) return false
    const { prompt, target } = pending
    if (answer === 'preset-view' && prompt.access !== 'read') return false
    const session = this.records.session(prompt.sessionId)
    if (!session || (target && !this.store.directory.find(target.terminalId))) {
      this.settle(pending, 'deny')
      return false
    }
    const preset =
      answer === 'preset-view' ? 'view' : answer === 'preset-unsafe' ? 'unsafe' : undefined
    if (preset && prompt.operation) return false
    // The answer is the one event: it names the preset it set.
    if (preset) this.records.setPreset(session.id, preset, false)
    else if (answer === 'session')
      if (prompt.operation)
        this.records.setRules(
          session.id,
          prompt.scope,
          [{ operation: prompt.operation, decision: 'allow' }],
          target,
        )
      else this.records.grant(session.id, target!, prompt.access)
    this.log(session, pending, answer)
    this.settle(pending, answer)
    return true
  }

  private log(session: AutomationSession, { prompt, target }: Pending, answer: AutomationAnswer) {
    this.records.log.event(
      session.id,
      target,
      prompt.operation
        ? {
            event: 'operation',
            operation: prompt.action ?? prompt.operation,
            label: prompt.label,
            objectId: prompt.scope || undefined,
            result: answer,
          }
        : { event: 'answer', access: prompt.access, answer },
    )
  }

  /** Settles every waiting question that matches, as a person's answer would. */
  settleWhere(
    matches: (prompt: AutomationPrompt, target?: AutomationLogTarget) => boolean,
    answer: AutomationAnswer,
  ) {
    for (const pending of this.pending.values())
      if (matches(pending.prompt, pending.target)) this.settle(pending, answer)
  }

  private settle(pending: Pending, answer: AutomationAnswer) {
    if (this.pending.get(pending.key) !== pending) return
    this.pending.delete(pending.key)
    clearTimeout(pending.timer)
    pending.settle(answer)
    this.publish()
  }

  private publish() {
    this.records.touched()
    this.store.publish()
  }
}
