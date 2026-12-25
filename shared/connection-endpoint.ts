/** The ways a machine can be reached; the server may allow only some of them. */
export const transports = ['local', 'ssh', 'connect'] as const
export type Transport = (typeof transports)[number]

/** The endpoint fields that identify a connection: changing one retires what was read through it. */
export function connectionIdentity(connection: {
  transport: Transport
  target?: string
  sshIdentityFile?: string
  sshKnownHostsFile?: string
}) {
  return {
    transport: connection.transport,
    ...(connection.transport === 'ssh'
      ? {
          target: connection.target?.trim() || '',
          sshIdentityFile: connection.sshIdentityFile || '',
          sshKnownHostsFile: connection.sshKnownHostsFile || '',
        }
      : {}),
  }
}

/** Runtime identity is its owning machine endpoint and the service socket it names. */
export function runtimeIdentity(
  runtime: {
    connectionId: string
    runtime: string
    herdrSession?: string
    herdrSocket?: string
  },
  connection?: Parameters<typeof connectionIdentity>[0],
) {
  return JSON.stringify([
    runtime.connectionId,
    runtime.runtime,
    runtime.herdrSession?.trim() || '',
    runtime.herdrSocket?.trim() || '',
    connection ? connectionIdentity(connection) : null,
  ])
}
