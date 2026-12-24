<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import { buildLabel } from '../../../../shared/build-info'
import { copyText } from '../../composables/clipboard'
import { frontendBuild } from '../../utils/build-info'
import CanvasGlyph from '../CanvasGlyph.vue'
import PwaControls from './PwaControls.vue'

const { t } = useI18n()
const build = buildLabel(frontendBuild)
const copyVersion = () => copyText(JSON.stringify(frontendBuild, null, 2))
const links = computed(() => [
  { href: './third-party-notices.txt', label: t('settings.thirdPartyNotices') },
  { href: 'https://github.com/easelyard/canvas', label: t('settings.sourceCode') },
])
</script>

<template>
  <div class="@container">
    <section class="about-identity">
      <span class="about-symbol"><CanvasGlyph name="canvas" :size="28" /></span>
      <div class="min-w-0 flex-1">
        <div class="about-name">Canvas</div>
        <div class="about-version">
          <span>{{ build }}</span>
          <UButton
            icon="i-lucide-copy"
            color="neutral"
            variant="ghost"
            size="xs"
            class="about-copy"
            :title="`${t('settings.copyFrontendVersion')}: ${build}`"
            :aria-label="`${t('settings.copyFrontendVersion')}: ${build}`"
            @click="copyVersion"
          />
        </div>
      </div>
    </section>
    <PwaControls class="mt-5" />
    <USeparator class="my-5" />
    <section class="about-links">
      <a
        v-for="link in links"
        :key="link.href"
        class="about-link"
        :href="link.href"
        target="_blank"
        rel="noopener noreferrer"
      >
        <span>{{ link.label }}</span>
        <UIcon name="i-lucide-external-link" class="about-link-icon" />
      </a>
      <div class="about-row">
        <span>{{ t('settings.license') }}</span>
        <span class="about-license">Apache-2.0</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.about-identity {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.about-symbol {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: color-mix(in oklab, var(--ui-primary) 12%, transparent);
  color: var(--ui-primary);
}
.about-name {
  font-size: var(--text-base);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}
.about-version {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  min-width: 0;
  margin-top: 0.125rem;
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}
.about-version > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.about-copy {
  flex: none;
}
.about-links {
  display: grid;
  gap: 0.75rem;
}
.about-link,
.about-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  min-width: 0;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.about-link {
  text-decoration: none;
}
.about-link:hover span {
  text-decoration: underline;
}
.about-link-icon {
  flex: none;
  width: 1rem;
  height: 1rem;
  color: var(--ui-text-muted);
}
.about-license {
  font-size: var(--text-xs);
  font-weight: 400;
  color: var(--ui-text-muted);
}
</style>
