<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationPrompt } from '../../../../shared/automation'
import { answerPrompt } from '../../composables/automation/actions'
import { useAutomationPlace } from '../../composables/automation/automation'
import { promptAnswers, usePromptTitle } from '../../composables/automation/prompts'
import { useTimeFormat } from '../../composables/time-format'
import PlaceLink from '../PlaceLink.vue'

// The requests waiting for a person, answered here as in their notices.
defineProps<{ prompts: AutomationPrompt[] }>()
const { t } = useI18n()
const format = useTimeFormat()
const place = useAutomationPlace()
const title = usePromptTitle()
/** The one prompt whose menu is open. */
const menuOpenId = ref<string>()
const presetItems = (prompt: AutomationPrompt): DropdownMenuItem[] => [
  { type: 'label', label: t('automation.prompt.presetDescription') },
  ...promptAnswers(prompt, true).map(({ label, value }) => ({
    label,
    onSelect: () => answerPrompt(prompt, value),
  })),
]
</script>

<template>
  <ol class="feature-list" :aria-label="t('automation.requests')">
    <li v-for="prompt in prompts" :key="prompt.id" class="feature-row highlighted">
      <div class="feature-row-line">
        <time class="feature-row-time">{{ format.when(prompt.askedAt) }}</time>
        <span aria-hidden="true">·</span>
        <PlaceLink v-bind="place(prompt.origin)" />
      </div>
      <p class="px-(--asset-row-pad) text-xs/normal">{{ title(prompt) }}</p>
      <div class="flex flex-wrap gap-2 px-(--asset-row-pad)">
        <UButton
          v-for="choice in promptAnswers(prompt, false)"
          :key="choice.value"
          color="neutral"
          variant="outline"
          size="xs"
          :label="choice.label"
          @click="answerPrompt(prompt, choice.value)"
        />
        <UDropdownMenu
          v-if="!prompt.operation"
          :open="menuOpenId === prompt.id"
          :items="presetItems(prompt)"
          :content="{ align: 'start' }"
          @update:open="(open: boolean) => (menuOpenId = open ? prompt.id : undefined)"
        >
          <UButton
            :active="menuOpenId === prompt.id"
            color="neutral"
            variant="outline"
            size="xs"
            trailing-icon="i-lucide-chevron-down"
            :label="t('automation.prompt.more')"
          />
        </UDropdownMenu>
      </div>
    </li>
  </ol>
</template>
