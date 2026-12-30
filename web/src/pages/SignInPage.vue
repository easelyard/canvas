<script setup lang="ts">
import { ref, watch } from 'vue'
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
import ResourceSplash from '../components/splash/ResourceSplash.vue'
import SplashBrandMark from '../components/splash/SplashBrandMark.vue'
import { useSplashProgress } from '../components/splash/use-splash-progress'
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

// Everything before a workspace exists: choosing an instance, reaching it, signing in.
const { t } = useI18n()
const router = useRouter()
const session = useSessionStore(),
  shell = useShellStore()
const password = ref('')
const splash = useSplashProgress()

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
        <SplashBrandMark
          v-if="splash.animating.value"
          class="login-brand"
          :size="27"
          :progress="splash.ratio.value"
        />
        <BrandMark v-else class="login-brand" :size="27" />
        <LanguageSelect />
      </header>
      <Transition name="splash-swap" mode="out-in">
        <ResourceSplash
          v-if="splash.showing.value"
          key="splash"
          :stage="splash.stage.value"
          :ratio="splash.ratio.value"
          :reduced-motion="splash.reducedMotion"
        />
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
