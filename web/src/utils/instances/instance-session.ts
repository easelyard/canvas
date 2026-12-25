import { instanceToken, resolveApiUrl } from './instance-url.ts'

interface Instance {
  id: string
  base: string
}
// An instance's device key survives sign-out. Repointing or removing it forgets the key.
const deviceStorageKey = (id: string) => `canvas:device-key:${id}`
export function deviceKey(
  instance: Instance,
  generate: () => string,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
) {
  const key = deviceStorageKey(instance.id)
  const stored = instanceToken(storage.getItem(key), instance.base)
  if (stored) return stored
  const token = generate()
  storage.setItem(key, JSON.stringify({ base: instance.base, token }))
  return token
}
/** Forget the instance's login, ending its session on the server when it had one. */
export function forgetInstanceLogin(
  instance: Instance,
  storage: Pick<Storage, 'getItem' | 'removeItem'> = localStorage,
) {
  const token = sessionToken(instance, storage)
  if (token)
    void fetch(resolveApiUrl(instance.base, '/api/logout'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      credentials: 'omit',
      keepalive: true,
    }).catch(() => {})
  removeSessionToken(instance.id, storage)
  storage.removeItem(deviceStorageKey(instance.id))
}
export const tokenKey = (id: string) => `canvas:session:${id}`
export function sessionToken(
  instance: Instance,
  storage: Pick<Storage, 'getItem'> = localStorage,
): string {
  return instanceToken(storage.getItem(tokenKey(instance.id)), instance.base)
}
export function storeSessionToken(
  instance: Instance,
  token: string,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
) {
  if (token) storage.setItem(tokenKey(instance.id), JSON.stringify({ base: instance.base, token }))
  else removeSessionToken(instance.id, storage)
}
export function removeSessionToken(
  id: string,
  storage: Pick<Storage, 'removeItem'> = localStorage,
) {
  storage.removeItem(tokenKey(id))
}
