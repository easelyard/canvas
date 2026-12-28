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

/** `CANVAS_PORT`: the port Canvas listens on. */
export function listenPort(value = process.env.CANVAS_PORT): number {
  if (value === undefined) return 3010
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new CanvasError('CANVAS_PORT must be a port from 1 to 65535')
  return port
}

/** A host and port as a URL authority, bracketing an IPv6 address. */
export const authority = (host: string, port: number) =>
  `${host.includes(':') ? `[${host}]` : host}:${port}`

/** The first address that other machines can reach, if the server listens on one. */
export const reachableHost = (hosts: string[]) =>
  hosts.find((host) => !loopback.includes(host) && !wildcard.includes(host))

/** The address a machine's launcher uses, on this machine: loopback when bound. */
export function machineHost(hosts: string[]) {
  const host = hosts.find((host) => loopback.includes(host)) ?? reachableHost(hosts) ?? '127.0.0.1'
  // An IPv6 address is bracketed wherever it is used: a URL, an `ssh -R` forward.
  return host.includes(':') ? `[${host}]` : host
}
