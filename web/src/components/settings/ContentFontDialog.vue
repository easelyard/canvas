<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UFieldGroup from '@nuxt/ui/components/FieldGroup.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInputMenu from '@nuxt/ui/components/InputMenu.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import { useContentFontEditor } from '../../composables/settings/content-font-editor'
import { FONT_CATALOG } from '../../utils/settings/font-catalog'
import UModal from '../CanvasModal.vue'
import SettingRow from './SettingRow.vue'

// The fonts of notes, files and terminals, in the order they are tried. There is nothing to
// confirm: an edit applies to every device as soon as its font has loaded.
const emit = defineEmits<{ close: [] }>()
const { t, n } = useI18n()
const { rows, ligatures, preview, loading, saving, failure, add, move, remove, retry, commit } =
  useContentFontEditor()
const families = [...FONT_CATALOG.map((font) => font.family), 'monospace']
const maxFonts = 12
const sample =
  '中文对齐  ABCD  012345\n天地玄黄  ABCD  012345\nconst x = a !== b && c => d;\n\ue0b0 \ue0b2 \uf07c  ~/canvas'
</script>

<template>
  <UModal
    :open="true"
    :title="t('settings.contentFont')"
    :ui="{ content: '[--dialog-width:28rem]' }"
    @update:open="(open) => open || emit('close')"
  >
    <template #body>
      <div class="grid gap-4">
        <ol class="grid gap-2" :aria-label="t('settings.fontOrder')">
          <li
            v-for="(row, index) in rows"
            :key="row.id"
            class="font-stack-entry flex min-w-0 flex-wrap items-center justify-end gap-2"
          >
            <span
              class="w-3 shrink-0 text-center text-xs tabular-nums text-dimmed"
              :title="t(index === 0 ? 'settings.primaryFont' : 'settings.fallbackFont')"
            >
              {{ n(index + 1) }}
            </span>
            <UInputMenu
              v-model="row.family"
              mode="autocomplete"
              :items="families"
              :open-on-focus="false"
              color="neutral"
              class="min-w-[min(100%,15rem)] flex-1"
              :aria-label="t('settings.font', { index: n(index + 1) })"
              :title="row.family"
              :placeholder="t('settings.fontPlaceholder')"
              :maxlength="100"
              @keydown.enter="commit"
              @update:open="(open: boolean) => open || commit()"
            >
              <template #empty>{{ t('settings.localFont') }}</template>
            </UInputMenu>
            <UFieldGroup>
              <UButton
                color="neutral"
                variant="ghost"
                icon="i-lucide-chevron-up"
                :disabled="index === 0"
                :aria-label="t('settings.moveFontUp', { index: n(index + 1) })"
                @click="move(index, -1)"
              />
              <UButton
                color="neutral"
                variant="ghost"
                icon="i-lucide-chevron-down"
                :disabled="index === rows.length - 1"
                :aria-label="t('settings.moveFontDown', { index: n(index + 1) })"
                @click="move(index, 1)"
              />
              <UButton
                color="neutral"
                variant="ghost"
                icon="i-lucide-x"
                :disabled="rows.length === 1"
                :aria-label="t('settings.deleteFont', { index: n(index + 1) })"
                @click="remove(index)"
              />
            </UFieldGroup>
          </li>
        </ol>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-plus"
          class="justify-self-start"
          :disabled="rows.length >= maxFonts"
          :aria-label="t('settings.addFont')"
          @click="add"
        >
          {{ t('settings.add') }}
        </UButton>
        <SettingRow :label="t('settings.ligatures')">
          <USwitch v-model="ligatures" :aria-label="t('settings.ligatures')" />
        </SettingRow>
        <UFormField
          :label="t('settings.preview')"
          :ui="{ labelWrapper: 'justify-start gap-2', hint: 'text-xs' }"
        >
          <template v-if="loading || saving" #hint>
            <span class="font-loading inline-flex items-center gap-1.5" role="status">
              <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />
              {{ t(saving ? 'settings.applying' : 'settings.loadingFont') }}
            </span>
          </template>
          <pre
            class="font-preview"
            :style="{ fontFamily: preview?.family, fontFeatureSettings: preview?.features }"
            :aria-busy="loading"
            :aria-label="t('settings.fontPreview')"
            >{{ sample }}</pre>
        </UFormField>
        <UAlert
          v-if="failure"
          color="error"
          variant="subtle"
          :title="failure"
          role="alert"
          :actions="[{ label: t('common.retry'), color: 'error', variant: 'link', onClick: retry }]"
        />
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.font-preview {
  margin: 0;
  padding: 0.75rem;
  min-height: 6.75rem;
  overflow: auto;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
  font-family: var(--content-font-family);
  font-size: var(--text-base);
  line-height: 1.6;
  white-space: pre;
  tab-size: 4;
}
</style>
