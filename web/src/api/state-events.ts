import { apiContext, apiFetch, isCurrentApi } from './api.ts'
import {
  createStateSubscription,
  type StateEventHandlers,
  type StateSubscription,
} from './state-subscription.ts'

/** The server publishes complete snapshots; reconnecting never needs event replay. */
export function subscribeState(receive: StateEventHandlers): StateSubscription {
  const context = apiContext()
  return createStateSubscription(receive, {
    open: (signal) => apiFetch('/api/events', { signal }, context),
    isCurrent: () => isCurrentApi(context),
    onUnauthorized: () => window.dispatchEvent(new Event('canvas:unauthorized')),
  })
}
