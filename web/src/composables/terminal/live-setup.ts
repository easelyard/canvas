import { computed, ref, shallowRef } from 'vue'
import type { LiveServerSummary } from '../../../../shared/live.ts'
import { errorMessage, notify } from '../notify.ts'
import {
  liveAddServer,
  liveAuthorization,
  liveAuthorize,
  liveFailure,
  liveRemoveServer,
  liveResetServer,
  liveServers,
  liveUnauthorized,
  preferLiveServer,
  preferredLiveServer,
} from './live.ts'

type SetupState =
  | { step: 'checking' }
  /** The owner of the server claims Canvas's credential at `url`. */
  | { step: 'unclaimed'; url: string }
  | { step: 'ready' }
  | { step: 'error'; message: string }

/**
 * The servers a window can stream to, the one chosen, and whether Canvas may stream there. Every
 * check is one request its owner asks for: nothing polls, here or on the server.
 */
export function useLiveSetup() {
  const servers = ref<LiveServerSummary[]>([])
  const serverId = ref('')
  const server = computed(() => servers.value.find(({ id }) => id === serverId.value))
  const state = shallowRef<SetupState>({ step: 'checking' })
  /** A check runs; the outcome of the last one stays until it is known. */
  const checking = ref(false)
  /** A request that changes the server's credential or the list runs. */
  const working = ref(false)
  let checkToken = 0

  function failed(reason: unknown) {
    state.value = { step: 'error', message: errorMessage(liveFailure(reason)) }
  }
  /** Lists the servers and shows the one shown before. */
  async function load() {
    state.value = { step: 'checking' }
    try {
      servers.value = (await liveServers()).servers
      const last = serverId.value || preferredLiveServer()
      choose((servers.value.find(({ id }) => id === last) ?? servers.value[0]!).id)
    } catch (reason) {
      failed(reason)
    }
  }
  function choose(id: string) {
    serverId.value = id
    preferLiveServer(id)
    state.value = { step: 'checking' }
    void check()
  }
  async function check() {
    if (!server.value) return load()
    const { id } = server.value
    const token = ++checkToken
    const current = () => serverId.value === id && checkToken === token
    checking.value = true
    try {
      const authorization = await liveAuthorization(id)
      if (!current()) return
      if (authorization.state === 'authorized') state.value = { step: 'ready' }
      else {
        const { url } = await liveAuthorize(id)
        if (current()) state.value = { step: 'unclaimed', url }
      }
    } catch (reason) {
      if (current()) failed(reason)
    } finally {
      if (current()) checking.value = false
    }
  }

  /** Resolves true when the server took the change. */
  async function change(task: () => Promise<void>) {
    if (working.value) return false
    working.value = true
    try {
      await task()
      return true
    } catch (reason) {
      notify.error(liveFailure(reason))
      return false
    } finally {
      working.value = false
    }
  }
  /** Makes a new credential for the owner to claim, in place of one that is refused. */
  const reset = () =>
    change(async () => {
      const { url } = await liveResetServer(serverId.value)
      state.value = { step: 'unclaimed', url }
    })
  /** A rejected credential leaves a new one to claim. */
  function refused(reason: unknown) {
    const rejected = liveUnauthorized(reason)
    if (rejected) void reset()
    return rejected
  }
  const add = (url: string) =>
    change(async () => {
      const added = (await liveAddServer(url)).server
      if (!servers.value.some(({ id }) => id === added.id)) servers.value.push(added)
      choose(added.id)
    })
  const remove = () =>
    change(async () => {
      await liveRemoveServer(serverId.value)
      await load()
    })

  return {
    servers,
    server,
    state,
    checking,
    working,
    load,
    choose,
    check,
    reset,
    refused,
    add,
    remove,
  }
}
