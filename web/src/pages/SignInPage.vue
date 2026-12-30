<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import ErrorAlert from '../components/ErrorAlert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import { buildLabel } from '../../../shared/build-info'
import BrandMark from '../components/BrandMark.vue'
import LanguageSelect from '../components/LanguageSelect.vue'
import InstanceSelect from '../components/instances/InstanceSelect.vue'
import InstanceSetup from '../components/instances/InstanceSetup.vue'
import { appResources } from '../composables/app-resources'
import {
  activeInstance,
  activeInstanceId,
  activeInstanceKey,
  hasActiveInstance,
  instances,
} from '../composables/instances/instances'
import { useSessionStore } from '../stores/session'
import { useShellStore } from '../stores/shell'
import { buildTitle } from '../utils/build-info'
import { stepSmoothProgress } from '../utils/smooth-progress'

// Everything before a workspace exists: choosing an instance, reaching it, signing in.
const { t } = useI18n()
const router = useRouter()
const session = useSessionStore(),
  shell = useShellStore()
const password = ref('')

const reducedMotion =
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const rawRatio = computed(() =>
  appResources.totalBytes.value > 0
    ? Math.min(1, appResources.loadedBytes.value / appResources.totalBytes.value)
    : appResources.ready.value
      ? 1
      : 0,
)

// Keep the Splash briefly through its smooth 100% landing and "Ready" settle only when a real
// cold download was actually shown; warm visits that mount already ready skip straight to the form.
const splashStage = ref<'loading' | 'ready' | 'done'>(appResources.ready.value ? 'done' : 'loading')
const smoothRatio = ref(appResources.ready.value ? 1 : rawRatio.value)
let velocity = 0
let rafId: number | undefined
let lastFrameTime = 0
let readyTimer: ReturnType<typeof setTimeout> | undefined

function stopSplashLoop() {
  if (rafId !== undefined) {
    cancelAnimationFrame(rafId)
    rafId = undefined
  }
  lastFrameTime = 0
}

function finishSplash() {
  stopSplashLoop()
  if (splashStage.value !== 'loading') return
  smoothRatio.value = 1
  if (reducedMotion) {
    splashStage.value = 'done'
    return
  }
  splashStage.value = 'ready'
  readyTimer = setTimeout(() => {
    splashStage.value = 'done'
  }, 280)
}

function tickSmooth(now: number) {
  const dt = lastFrameTime ? (now - lastFrameTime) / 1000 : 1 / 60
  lastFrameTime = now
  const target = appResources.ready.value ? 1 : rawRatio.value
  const omega = appResources.ready.value ? 9 : 4.5
  const maxSpeed = appResources.ready.value ? 1.8 : 0.75
  const next = stepSmoothProgress(
    { value: smoothRatio.value, velocity },
    target,
    dt,
    omega,
    maxSpeed,
  )
  smoothRatio.value = next.value
  velocity = next.velocity
  if (appResources.ready.value && smoothRatio.value >= 1) {
    finishSplash()
    return
  }
  rafId = requestAnimationFrame(tickSmooth)
}

watch(
  [() => appResources.ready.value, () => appResources.error.value],
  ([ready, error]) => {
    clearTimeout(readyTimer)
    if (error) {
      stopSplashLoop()
      splashStage.value = 'loading'
      return
    }
    if (splashStage.value === 'done') return
    if (reducedMotion) {
      smoothRatio.value = rawRatio.value
      if (ready) splashStage.value = 'done'
      return
    }
    if (rafId === undefined) rafId = requestAnimationFrame(tickSmooth)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopSplashLoop()
  clearTimeout(readyTimer)
})

const showingSplash = computed(
  () => Boolean(appResources.error.value) || splashStage.value !== 'done',
)
const brandProgress = computed(() =>
  showingSplash.value && !appResources.error.value && !reducedMotion
    ? smoothRatio.value
    : undefined,
)
const resourceSizeLabel = computed(() => {
  const mib = 1024 * 1024
  const displayedBytes =
    splashStage.value === 'done' || reducedMotion
      ? appResources.loadedBytes.value
      : smoothRatio.value * appResources.totalBytes.value
  return `${(displayedBytes / mib).toFixed(1)} / ${(appResources.totalBytes.value / mib).toFixed(1)} MiB`
})
const resourcePercent = computed(() => Math.round(smoothRatio.value * 100))

watch(activeInstanceId, () => {
  password.value = ''
})
async function signIn() {
  if (await session.login(password.value)) password.value = ''
}
</script>

<template>
  <div class="login-screen" :class="{ 'mobile-layout': shell.mobile }" :style="shell.viewportStyle">
    <main class="login-content">
      <header class="login-header">
        <BrandMark class="login-brand" :size="27" :progress="brandProgress" />
        <LanguageSelect />
      </header>
      <Transition name="splash-swap" mode="out-in">
        <div v-if="showingSplash" key="splash" class="resource-splash" role="status">
          <template v-if="appResources.error.value">
            <UAlert color="error" variant="subtle" :title="appResources.error.value" role="alert">
              <template #actions>
                <UButton
                  color="error"
                  variant="soft"
                  size="xs"
                  :label="t('common.retry')"
                  @click="appResources.retry"
                />
              </template>
            </UAlert>
          </template>
          <template v-else>
            <div class="resource-splash-row">
              <div class="resource-status-slot" :class="{ 'is-ready': splashStage === 'ready' }">
                <span class="resource-status-loading tabular-nums">
                  {{
                    t('common.loadingResources', {
                      loaded: appResources.loadedCount.value,
                      total: appResources.totalCount.value,
                    })
                  }}
                </span>
                <span class="resource-status-ready" aria-hidden="true">
                  <UIcon name="i-lucide-check" class="size-3.5 text-primary" />
                  <span>{{ t('common.ready') }}</span>
                </span>
              </div>
              <span
                class="resource-size-label tabular-nums text-dimmed"
                :class="{ 'is-ready': splashStage === 'ready' }"
              >
                {{ resourceSizeLabel }}
              </span>
            </div>
            <div
              class="resource-progress-track"
              role="progressbar"
              :aria-label="t('common.progress')"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="resourcePercent"
            >
              <div
                class="resource-progress-fill"
                :style="{ transform: `scaleX(${smoothRatio.toFixed(5)})` }"
              >
                <div v-if="splashStage === 'loading'" class="resource-progress-sheen" />
              </div>
            </div>
          </template>
        </div>
        <div v-else key="content">
          <InstanceSelect v-if="instances.length" />
          <InstanceSetup
            v-if="
              !hasActiveInstance ||
              (!session.unknownInstance && !session.checking && session.unavailable)
            "
            :key="activeInstanceKey"
            :message="session.setupMessage ? t(session.setupMessage) : ''"
            @connect="session.connect"
          />
          <div v-else-if="session.unknownInstance" class="login-form">
            <UAlert
              color="warning"
              variant="subtle"
              :title="t('canvasUi.unknownInstance')"
              role="status"
            />
            <UButton
              size="lg"
              block
              @click="router.push({ name: 'instance', params: { instance: activeInstance.id } })"
            >
              {{ t('canvasUi.openInstance') }}
            </UButton>
          </div>
          <div v-else-if="session.checking" class="instance-checking" role="status">
            <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
            {{ t('common.loading') }}
          </div>
          <UAlert
            v-else-if="session.mismatch"
            color="error"
            variant="subtle"
            :title="session.mismatch"
            role="alert"
          >
            <template #actions>
              <UButton
                color="error"
                variant="soft"
                size="xs"
                :label="t('common.retry')"
                @click="session.connect"
              />
            </template>
          </UAlert>
          <form v-else class="login-form" @submit.prevent="signIn">
            <div class="login-endpoint">
              <p class="login-address" :title="activeInstance.base">{{ activeInstance.base }}</p>
              <span
                v-if="session.serverBuild"
                class="login-version"
                :title="buildTitle(session.serverBuild.build)"
              >
                {{ buildLabel(session.serverBuild.build) }}
              </span>
            </div>
            <UFormField :label="t('app.username')" required>
              <UInput
                v-model="session.username"
                name="username"
                autocomplete="username"
                required
                :autofocus="!session.username"
                size="lg"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="t('app.passwordLabel')" required>
              <UInput
                v-model="password"
                name="password"
                type="password"
                autocomplete="current-password"
                required
                :autofocus="!!session.username"
                size="lg"
                class="w-full"
              />
            </UFormField>
            <ErrorAlert :message="session.loginError" />
            <UButton type="submit" size="lg" block :loading="session.signingIn">
              {{ session.signingIn ? t('app.signingIn') : t('app.signIn') }}
            </UButton>
          </form>
        </div>
      </Transition>
    </main>
    <div :ref="shell.adoptOverlayRoot" class="overlay-root" />
  </div>
</template>

<style scoped>
.login-screen {
  display: flex;
  justify-content: center;
  align-items: safe center;
  overflow: auto;
  background: var(--ui-bg-muted);
  padding: 1.5rem;
}
.login-content {
  width: 20.75rem;
  max-width: 100%;
}
.login-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 2rem;
}
.login-form {
  display: grid;
  gap: 1rem;
}
.login-endpoint {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
  min-width: 0;
}
.login-address,
.login-version {
  min-width: 0;
  font-size: var(--text-xs);
}
.login-version {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.login-address {
  flex: 1;
  margin: 0.25rem;
  font-size: var(--text-sm);
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.login-version {
  max-width: 52%;
  color: var(--ui-text-dimmed);
}
.instance-checking {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 5rem;
  color: var(--ui-text-muted);
  font-size: var(--text-sm);
}
.resource-splash {
  display: grid;
  gap: 0.625rem;
}
.resource-splash-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 1.25rem;
  font-size: var(--text-sm);
  color: var(--ui-text-muted);
}
.resource-status-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 1.25rem;
}
.resource-status-loading,
.resource-status-ready {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  white-space: nowrap;
  transition:
    opacity 200ms ease,
    transform 200ms ease;
}
.resource-status-ready {
  position: absolute;
  inset: 0 auto auto 0;
  opacity: 0;
  transform: translateY(3px);
  color: var(--ui-text-highlighted);
}
.resource-status-slot.is-ready .resource-status-loading {
  opacity: 0;
  transform: translateY(-3px);
}
.resource-status-slot.is-ready .resource-status-ready {
  opacity: 1;
  transform: translateY(0);
}
.resource-size-label {
  transition: opacity 200ms ease;
}
.resource-size-label.is-ready {
  opacity: 0.45;
}
.resource-progress-track {
  position: relative;
  width: 100%;
  height: 0.25rem;
  border-radius: 9999px;
  background: var(--ui-bg-accented);
  overflow: hidden;
}
.resource-progress-fill {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 9999px;
  background: var(--ui-primary);
  transform-origin: left center;
  overflow: hidden;
}
.resource-progress-sheen {
  position: absolute;
  inset: 0;
  width: 45%;
  background: linear-gradient(90deg, transparent 0%, rgb(255 246 238 / 0.48) 50%, transparent 100%);
  animation: resource-sheen 1.35s ease-in-out infinite;
}
@keyframes resource-sheen {
  from {
    transform: translateX(-120%);
  }
  to {
    transform: translateX(320%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .resource-progress-sheen {
    display: none;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .splash-swap-enter-active,
  .splash-swap-leave-active {
    transition:
      opacity 220ms cubic-bezier(0.22, 1, 0.36, 1),
      transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .splash-swap-enter-from {
    opacity: 0;
    transform: translateY(5px);
  }
  .splash-swap-leave-to {
    opacity: 0;
    transform: translateY(-3px);
  }
}
/* The strip beside the native controls drags the window, over a page that keeps clear of it. */
@media (display-mode: window-controls-overlay) {
  .login-screen {
    padding-top: calc(var(--window-controls-height) + 1rem);
  }
  .login-screen::before {
    content: '';
    position: fixed;
    inset: 0 0 auto;
    height: var(--window-controls-height);
    background: var(--window-controls-color);
    -webkit-app-region: drag;
    app-region: drag;
  }
  .login-content {
    position: relative;
    -webkit-app-region: no-drag;
    app-region: no-drag;
  }
}
</style>
