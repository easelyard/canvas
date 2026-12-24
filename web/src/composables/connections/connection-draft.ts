import { computed, reactive, ref } from 'vue'
import { connectionIdentity } from '../../../../shared/connection-endpoint.ts'
import { api, apiContext, segment, uuid } from '../../api/api.ts'
import type { Connection, Runtime } from '../../api/types.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { notify } from '../notify.ts'
import {
  connectionProblems,
  defaultRuntimeName,
  runtimeProblems,
  type RuntimeDraft,
} from '../../utils/connections/connection-draft.ts'
import { pairingLink } from '../../utils/connections/connection-display.ts'

/** What the server is sent of a runtime. */
const runtimeBody = ({ name, runtime, herdrSession, herdrSocket }: RuntimeDraft) =>
  JSON.stringify({
    name: name.trim(),
    runtime,
    herdrSession: herdrSession?.trim() ?? '',
    herdrSocket: herdrSocket?.trim() ?? '',
  })

/** A connection and its runtimes while they are edited, and the requests that store them. */
export function useConnectionDraft(existing?: Connection) {
  const workspace = useWorkspaceStore()
  const connection = reactive({
    id: '',
    name: '',
    transport: workspace.state?.allowedTransports?.[0] ?? ('local' as Connection['transport']),
    target: '',
    sshIdentityFile: '',
    sshKnownHostsFile: '',
    ...existing,
    cli: { ...existing?.cli },
  })
  const runtimes = ref<RuntimeDraft[]>(
    workspace.runtimes
      .filter((runtime) => runtime.connectionId === existing?.id)
      .map(({ id, name, runtime, herdrSession, herdrSocket }) => ({
        key: id,
        id,
        name,
        runtime,
        herdrSession,
        herdrSocket,
      })),
  )
  /** Adds a runtime and returns its key. */
  function addRuntime() {
    const key = uuid()
    runtimes.value.push({ key, name: defaultRuntimeName.hc, runtime: 'hc' })
    return key
  }
  const valid = computed(
    () =>
      (workspace.state?.allowedTransports?.includes(connection.transport) ?? true) &&
      [connectionProblems(connection), ...runtimes.value.map(runtimeProblems)].every((problems) =>
        Object.values(problems).every((problem) => !problem),
      ),
  )

  /** Everything that decides which services are reached; names are not part of it. */
  const endpoints = computed(() =>
    JSON.stringify([
      connectionIdentity(connection),
      runtimes.value.map(({ runtime, herdrSession, herdrSocket }) => [
        runtime,
        herdrSession || '',
        herdrSocket || '',
      ]),
    ]),
  )
  const opened = endpoints.value
  const sameEndpoints = computed(() => endpoints.value === opened)

  /** What the server holds of each runtime, as this draft knows it: only what differs is sent. */
  const stored = new Map(runtimes.value.map((runtime) => [runtime.id!, runtimeBody(runtime)]))
  /** A pairing code is issued once, so it is kept for the retry of a save that failed after it. */
  let pairingUrl = ''
  /**
   * Stores the draft, and answers the URL that a new machine pairs with, if there is one. After a
   * failure it goes on from what was stored.
   */
  async function save() {
    const context = apiContext()
    const send = <T>(method: string, path: string, body?: string) =>
      api<T>(path, { method, body }, context)

    const { id, ...fields } = connection
    const ssh = fields.transport === 'ssh'
    const saved = await send<Connection & { code?: string }>(
      id ? 'PATCH' : 'POST',
      id ? `/api/connections/${segment(id)}` : '/api/connections',
      JSON.stringify({
        ...fields,
        name: fields.name.trim(),
        target: (ssh && fields.target?.trim()) || '',
        sshIdentityFile: (ssh && fields.sshIdentityFile?.trim()) || '',
        sshKnownHostsFile: (ssh && fields.sshKnownHostsFile?.trim()) || '',
      }),
    )
    connection.id = saved.id
    if (saved.transport !== 'connect') pairingUrl = ''
    else if (saved.code) pairingUrl = pairingLink(context.base, saved.code)

    for (const runtime of runtimes.value) {
      const body = runtimeBody(runtime)
      if (runtime.id && stored.get(runtime.id) === body) continue
      const { id } = runtime.id
        ? await send<Runtime>('PATCH', `/api/runtimes/${segment(runtime.id)}`, body)
        : await send<Runtime>('POST', `/api/connections/${segment(saved.id)}/runtimes`, body)
      runtime.id = id
      stored.set(id, body)
    }
    for (const id of stored.keys()) {
      if (runtimes.value.some((runtime) => runtime.id === id)) continue
      await send('DELETE', `/api/runtimes/${segment(id)}`)
      stored.delete(id)
    }
    await workspace.reload().catch(notify.error)
    return pairingUrl
  }
  return { connection, runtimes, addRuntime, valid, sameEndpoints, save }
}
