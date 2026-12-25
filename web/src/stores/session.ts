import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { useEventListener } from '@vueuse/core'
import {
  api,
  apiContext,
  apiUrl,
  isCurrentApi,
  requireCurrentApi,
  resetApiRequests,
  setSessionToken,
  uuid,
  write,
  ApiError,
} from '../api/api.ts'
import { compatibility } from '../utils/instances/compatibility.ts'
import { frontendBuild } from '../utils/build-info.ts'
import { notify } from '../composables/notify.ts'
import { t } from '../plugins/i18n.ts'
import {
  activeInstance,
  hasActiveInstance,
  invalidInstanceLink,
  rememberInstance,
  rememberInstanceUsername,
} from '../composables/instances/instances.ts'
import { deviceKey } from '../utils/instances/instance-session.ts'
import { isCanvasSession } from '../utils/instances/instance-url.ts'
import {
  instanceBuild,
  observeInstanceBuild,
  staleInstanceBuild,
} from '../composables/instances/instance-builds.ts'
import { flushComposers } from '../composables/terminal/composers.ts'
import { useEditsStore } from './edits.ts'
import { useWorkspaceStore } from './workspace.ts'

type LeaveGuard = () => Promise<boolean> | boolean

/** Who is signed in to the active instance, and the checks that decide it. */
export const useSessionStore = defineStore('session', () => {
  const workspace = useWorkspaceStore()
  /** False only until the first instance check has started. */
  const ready = ref(false)
  const authenticated = ref(false)
  const checking = ref(false)
  const unavailable = ref(invalidInstanceLink)
  const setupMessage = ref(invalidInstanceLink ? 'instances.invalidUrl' : '')
  const username = ref('')
  const deviceId = ref<string>()
  const signingIn = ref(false)
  const failure = shallowRef<unknown>()
  /** The address names an instance this browser has not saved. */
  const unknownInstance = ref<string>()
  const serverBuild = computed(() => instanceBuild(activeInstance.value))
  /** How this build and the server's compare; compatible until the server has answered. */
  const serverCompatibility = computed(() => {
    const server = serverBuild.value?.build.version
    return server ? compatibility(frontendBuild.version, server) : 'compatible'
  })
  const mismatch = computed(() => {
    const server = serverBuild.value?.build.version
    return server && serverCompatibility.value === 'incompatible'
      ? t('instances.incompatible', { web: frontendBuild.version, server })
      : ''
  })
  const warned = new Set<string>()
  function acceptBuild(
    context: ReturnType<typeof apiContext>,
    build: Parameters<typeof observeInstanceBuild>[1],
  ) {
    observeInstanceBuild(context, build)
    if (serverCompatibility.value === 'incompatible') return false
    const key = context.base + '/' + build.version
    if (!warned.has(key) && serverCompatibility.value === 'warning') {
      warned.add(key)
      notify.warning(
        t('instances.versionWarning', { web: frontendBuild.version, server: build.version }),
      )
    }
    return true
  }
  const loginError = computed(() => {
    const reason = failure.value
    if (!reason) return ''
    if (reason instanceof ApiError && reason.status === 401) return t('common.invalidCredentials')
    if (reason instanceof ApiError && reason.status === 429) return t('common.tooManyAttempts')
    return reason instanceof Error ? reason.message : t('app.loginFailed')
  })
  let activation = 0
  let sessionCheck: Promise<void> | undefined
  const leaveGuards = new Set<LeaveGuard>()

  watch([authenticated, username], ([signedIn, name]) => {
    if (signedIn && name) rememberInstanceUsername(name)
  })

  /** Views with unsaved, undecided work (a layout draft) may keep the user on the instance. */
  function onBeforeLeave(guard: LeaveGuard) {
    leaveGuards.add(guard)
    return () => leaveGuards.delete(guard)
  }
  /** Everything the user did is stored, or they chose to stay. */
  async function canLeave() {
    for (const guard of leaveGuards) if (!(await guard())) return false
    return !authenticated.value || ((await useEditsStore().flushAll()) && (await flushComposers()))
  }

  function reset() {
    workspace.reset()
    resetApiRequests()
    authenticated.value = false
    deviceId.value = undefined
    signingIn.value = false
    failure.value = undefined
    username.value = activeInstance.value.username || ''
  }
  /** Check the active instance and, when it already has a session, load its workspace. */
  async function activate() {
    const current = ++activation
    reset()
    ready.value = true
    checking.value = true
    unavailable.value = false
    setupMessage.value = ''
    if (!hasActiveInstance.value) {
      checking.value = false
      unavailable.value = true
      return
    }
    const context = apiContext()
    staleInstanceBuild(context)
    try {
      const session = await api<unknown>(
        '/api/session',
        { signal: AbortSignal.timeout(15_000) },
        context,
      )
      requireCurrentApi(context)
      if (!isCanvasSession(session)) throw new Error('Invalid Canvas session')
      if (!acceptBuild(context, session.server)) return
      rememberInstance()
      if (!session.authenticated && context.token) setSessionToken('')
      authenticated.value = session.authenticated
      deviceId.value = session.deviceId
      username.value = session.username
      if (authenticated.value) await workspace.load()
    } catch {
      if (current === activation && isCurrentApi(context)) unavailable.value = true
    } finally {
      if (current === activation) checking.value = false
    }
  }
  /** Put the instance away without checking another, as for an unknown address. */
  function suspend() {
    activation++
    reset()
    ready.value = true
    checking.value = false
  }
  function connect() {
    if (!checking.value) void activate()
  }
  async function login(password: string) {
    const context = apiContext()
    signingIn.value = true
    failure.value = undefined
    try {
      const session = await api<{ token: string }>(
        '/api/login',
        {
          method: 'POST',
          body: JSON.stringify({
            username: username.value,
            password,
            deviceKey: deviceKey(context, uuid),
          }),
        },
        context,
      )
      requireCurrentApi(context)
      if (!isCanvasSession(session)) throw new Error('Invalid Canvas session')
      if (!acceptBuild(context, session.server)) return false
      setSessionToken(session.token)
      deviceId.value = session.deviceId
      username.value = session.username
      authenticated.value = true
      await workspace.load()
      return true
    } catch (reason) {
      if (
        context.id === activeInstance.value.id &&
        !(reason instanceof Error && reason.name === 'AbortError')
      )
        failure.value = reason
      return false
    } finally {
      if (context.id === activeInstance.value.id) signingIn.value = false
    }
  }
  function signOut() {
    // First, so that unsaved work is put away before anything could send it without a session.
    reset()
    setSessionToken('')
    checking.value = false
  }
  async function logout() {
    if (!(await canLeave())) return
    const context = apiContext()
    await write('/api/logout', 'POST')
    if (isCurrentApi(context)) signOut()
  }
  /**
   * Ask the server who this tab is and which build it runs. A 401 may come from a stale request, so
   * only this endpoint signs out; a server of another major version puts the workspace away with
   * its unsaved work kept for later. A transient transport failure changes nothing.
   */
  function verifySession() {
    const context = apiContext()
    if (!context.token || sessionCheck) return sessionCheck
    sessionCheck = (async () => {
      try {
        const response = await fetch(apiUrl('/api/session', context), {
          headers: new Headers({ Authorization: `Bearer ${context.token}` }),
          credentials: 'omit',
          cache: 'no-store',
          signal: AbortSignal.any([context.signal, AbortSignal.timeout(10_000)]),
        })
        if (!isCurrentApi(context)) return
        if (response.status === 401) {
          signOut()
          return
        }
        if (!response.ok) return
        const session: unknown = await response.json()
        if (!isCurrentApi(context) || !isCanvasSession(session)) return
        if (!acceptBuild(context, session.server)) {
          reset()
          return
        }
        if (session.authenticated === false) signOut()
      } catch {
        /* A transient transport failure must not sign out a valid session. */
      } finally {
        sessionCheck = undefined
      }
    })()
    return sessionCheck
  }
  useEventListener(window, 'canvas:unauthorized', () => void verifySession())
  // Another tab signed this instance in or out.
  useEventListener(window, 'canvas:session-changed', () => void activate())

  return {
    ready,
    authenticated,
    deviceId,
    checking,
    unavailable,
    setupMessage,
    username,
    unknownInstance,
    signingIn,
    loginError,
    serverBuild,
    mismatch,
    onBeforeLeave,
    canLeave,
    verifySession,
    activate,
    suspend,
    connect,
    login,
    logout,
  }
})
