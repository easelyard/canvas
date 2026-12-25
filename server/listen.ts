// The addresses the server listens on, and what others may call them.
import { CanvasError } from '../cli/errors.ts'

const loopback = ['127.0.0.1', '::1', 'localhost']
const wildcard = ['0.0.0.0', '::']

/** `CANVAS_HOST`: one address, or several separated by commas. */
export function listenHosts(): string[] {
  const hosts = (process.env.CANVAS_HOST ?? '127.0.0.1')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean)
  if (!hosts.length) throw new CanvasError('CANVAS_HOST requires a listening address')
  return [...new Set(hosts)]
}

/** The first address that other machines can reach, if the server listens on one. */
export const reachableHost = (hosts: string[]) =>
  hosts.find((host) => !loopback.includes(host) && !wildcard.includes(host))

/** The address a machine's launcher uses, on this machine: loopback when bound. */
export function machineHost(hosts: string[]) {
  const host = hosts.find((host) => loopback.includes(host)) ?? reachableHost(hosts) ?? '127.0.0.1'
  // An IPv6 address is bracketed wherever it is used: a URL, an `ssh -R` forward.
  return host.includes(':') ? `[${host}]` : host
}
