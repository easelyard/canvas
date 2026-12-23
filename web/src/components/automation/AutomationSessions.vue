<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationSessionView } from '../../../../shared/automation'
import type { Page } from '../../../../shared/paging'
import { deleteHistory } from '../../composables/automation/actions'
import { useAutomation } from '../../composables/automation/automation'
import { useFeatureHeader } from '../../composables/feature/feature-header'
import { useMobileLayout } from '../../composables/mobile-layout'
import FeatureEmpty from '../feature/FeatureEmpty.vue'
import FeatureFailure from '../feature/FeatureFailure.vue'
import FeatureGroup from '../feature/FeatureGroup.vue'
import FeaturePage from '../feature/FeaturePage.vue'
import FeaturePager from '../feature/FeaturePager.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import AutomationPrompts from './AutomationPrompts.vue'
import AutomationSessionCard from './AutomationSessionCard.vue'

// What waits for an answer, every session that runs, and below them the ended ones a page at a time.
const props = defineProps<{
  list?: Page<AutomationSessionView>
  pending: boolean
  failure: unknown
}>()
const emit = defineEmits<{ retry: [] }>()
const page = defineModel<number>('page', { required: true })
const size = defineModel<number>('size', { required: true })
const { t } = useI18n()
const touch = useMobileLayout()
const automation = useAutomation()
const prompts = computed(() => automation.summary.value?.prompts ?? [])
const running = computed(() => props.list?.items.filter((session) => !session.ended) ?? [])
const ended = computed(() => props.list?.items.filter((session) => session.ended) ?? [])
const total = computed(() => props.list?.total ?? 0)

useFeatureHeader(() => ({
  title: t('automation.title'),
  count: t('automation.sessionCount', automation.sessions.value.length),
}))

const frame = useTemplateRef('frame')
watch(page, () => frame.value?.scroller?.scrollTo({ top: 0 }))
</script>

<template>
  <FeaturePage ref="frame">
    <template #status>
      <FeatureFailure v-if="failure && list" compact :error="failure" @retry="emit('retry')" />
    </template>
    <FeatureFailure v-if="failure && !list" :error="failure" @retry="emit('retry')" />
    <FeatureSkeleton v-else-if="!list" variant="card" :rows="2" />
    <template v-else>
      <AutomationPrompts v-if="prompts.length" :prompts="prompts" />
      <FeatureEmpty
        v-else-if="!list.items.length"
        icon="i-lucide-bot"
        :title="t('automation.emptyTitle')"
        :description="t('automation.emptyDescription')"
      />
      <!-- With nothing running the group still says so, which tells the history below it apart. -->
      <FeatureGroup
        v-if="list.items.length"
        :title="t('automation.running')"
        :empty="running.length ? undefined : t('automation.runningEmpty')"
      >
        <div class="feature-cards">
          <AutomationSessionCard v-for="item in running" :key="item.id" :session="item" />
        </div>
      </FeatureGroup>
      <FeatureGroup v-if="ended.length" :title="t('automation.history')" rule>
        <template #actions>
          <UButton
            color="error"
            variant="ghost"
            size="xs"
            icon="i-lucide-trash-2"
            :label="t('automation.forgetAll')"
            @click="deleteHistory(total)"
          />
        </template>
        <div class="feature-cards">
          <AutomationSessionCard v-for="item in ended" :key="item.id" :session="item" />
        </div>
      </FeatureGroup>
    </template>
    <template #footer>
      <FeaturePager
        v-model:page="page"
        v-model:size="size"
        :total="total"
        :compact="touch"
        :busy="pending"
        :size-label="t('automation.pageSize')"
      />
    </template>
  </FeaturePage>
</template>
