import type { TerminalRef } from '../../../../../shared/ids.ts'

export interface RuntimeMutationDeps {
  write<T = void>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<T>
  refreshRuntime(runtimeId: string): Promise<void>
}

const runtimePath = (runtimeId: string) => `/api/runtimes/${encodeURIComponent(runtimeId)}`

/** Rename or close a native space, then refresh only its owning runtime. */
export async function mutateRuntimeSpace(
  deps: RuntimeMutationDeps,
  runtimeId: string,
  nativeSpaceId: string,
  operation: 'rename' | 'close',
  name?: string,
) {
  const rename = operation === 'rename'
  await deps.write(
    `${runtimePath(runtimeId)}/spaces/${encodeURIComponent(nativeSpaceId)}`,
    rename ? 'PATCH' : 'DELETE',
    { ...(rename ? { name } : {}) },
  )
  await deps.refreshRuntime(runtimeId)
}

/** Rename or close a native window, then refresh only its owning runtime. */
export async function mutateRuntimeWindow(
  deps: RuntimeMutationDeps,
  runtimeId: string,
  terminalId: string,
  operation: 'rename' | 'close',
  name?: string,
) {
  const rename = operation === 'rename'
  await deps.write(
    `/api/terminals/${encodeURIComponent(terminalId)}`,
    rename ? 'PATCH' : 'DELETE',
    {
      ...(rename ? { name } : {}),
    },
  )
  await deps.refreshRuntime(runtimeId)
}

/** Create a native space or window, optionally place it on a canvas, then refresh only its runtime. */
export async function createRuntimeWindow(
  deps: RuntimeMutationDeps & {
    placeCreated?: (terminalId: string) => Promise<void>
    wanted: () => boolean
    markPending: (target: TerminalRef) => void
    isPending: (target: TerminalRef) => boolean
    makeTarget: (terminalId: string) => TerminalRef
    reveal: (target: TerminalRef, terminalId: string) => Promise<void>
  },
  options: {
    runtimeId: string
    nativeSpaceId?: string
    name?: string
    referenceTerminalId?: string
    existingTerminalId?: string
  },
) {
  const { runtimeId, nativeSpaceId, name, referenceTerminalId, existingTerminalId } = options
  const terminalId =
    existingTerminalId ??
    (
      await deps.write<{ terminalId: string }>(
        `${runtimePath(runtimeId)}/spaces${nativeSpaceId ? `/${encodeURIComponent(nativeSpaceId)}/terminals` : ''}`,
        'POST',
        { ...(name?.trim() ? { name: name.trim() } : {}), referenceTerminalId },
      )
    ).terminalId
  if (deps.placeCreated) await deps.placeCreated(terminalId)
  const target = deps.makeTarget(terminalId)
  if (deps.wanted()) deps.markPending(target)
  await deps.refreshRuntime(runtimeId)
  if (!deps.wanted() || !deps.isPending(target)) return
  await deps.reveal(target, terminalId)
}
