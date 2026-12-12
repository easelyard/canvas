/** The endpoint fields that identify a connection: changing one retires what was read through it. */
export function connectionIdentity(connection: {
  transport: 'local' | 'ssh' | 'connect'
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
