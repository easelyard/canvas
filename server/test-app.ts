// Test fixture: the HTTP app over a store, with the services a test needs, whole or in part.
import type { Account } from './account.ts'
import { createApp } from './app.ts'
import { Events } from './channels.ts'
import type { AppServices } from './routes/context.ts'
import type { Store } from './state.ts'

/** An account no password opens. */
const account: Account = { username: 'fixture', passwordHash: 'unused' }

type Parts = Partial<Pick<AppServices, 'closeConnection'>> & {
  [Name in Exclude<keyof AppServices, 'closeConnection'>]?: Partial<AppServices[Name]>
}

/** With no more than these, nothing happens on the machines; a request for anything else fails. */
const idle: Parts = {
  accounts: { account },
  allowedOrigins: new Set(),
  terminals: { notifications: new Events() },
  watchers: {
    changes: new Events(),
    current: () => [],
    view: () => ({ [Symbol.dispose]() {} }),
    sync() {},
    refreshAll() {},
    async start(runtime, run, read) {
      await run(runtime, new AbortController().signal)
      return read(runtime)
    },
  },
  closeConnection() {},
}

export const testApp = (store: Store, parts: Parts = {}) =>
  createApp({ ...idle, ...parts, store } as AppServices)
