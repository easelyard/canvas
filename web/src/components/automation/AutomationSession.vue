<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationSessionView } from '../../../../shared/automation'
import { useAutomation, useAutomationSession } from '../../composables/automation/automation'
import { objectTitle } from '../../composables/automation/object-access'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useFeatureHeader } from '../../composables/feature/feature-header'
import { timelineModes, useTimelineMode } from '../../composables/feature/timeline-mode'
import { rowsOf } from '../../utils/automation/automation-entries'
import { sessionObjects, type AutomationObject } from '../../utils/automation/automation-objects'
import FeatureFailure from '../feature/FeatureFailure.vue'
import FeatureGroup from '../feature/FeatureGroup.vue'
import FeaturePage from '../feature/FeaturePage.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationGrantDialog from './AutomationGrantDialog.vue'
import AutomationObjectCard from './AutomationObjectCard.vue'
import AutomationPermissions from './AutomationPermissions.vue'
import AutomationSessionCard from './AutomationSessionCard.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// One session with the objects it may use and what it did, or one of those objects alone.
const props = defineProps<{
  id: string
  objectId?: string
  /** The session as the list has it, which is shown until its own answer comes. */
  listed?: AutomationSessionView
}>()
const { t } = useI18n()
const { workspace, route } = useCanvasScene()
const automation = useAutomation()
const { result, failure, refresh } = useAutomationSession(props.id)
const session = computed(() => (result.value === undefined ? props.listed : result.value))

/** A canvas or a note goes by the name it has now; a record keeps the others' names. */
function currentName({ kind, id }: AutomationObject) {
  if (kind === 'canvas') return workspace.canvases.find((canvas) => canvas.id === id)?.name
  if (kind === 'note') return workspace.noteById(id)?.title
}
const objects = computed(() =>
  session.value
    ? sessionObjects(session.value, automation.summary.value?.edits ?? []).map((item) => ({
        ...item,
        name: currentName(item) || item.name || objectTitle(item.kind),
      }))
    : [],
)
const object = computed(() => objects.value.find((item) => item.id === props.objectId))
const dots = computed(() => {
  const timeline = session.value?.timeline ?? []
  const { terminal, id } = object.value ?? {}
  if (!id) return timeline
  return timeline
    .map((dot) => ({ ...dot, rows: rowsOf(dot.rows, terminal, id) }))
    .filter((dot) => dot.rows.length)
})
const mode = useTimelineMode('automation')

// What is no longer kept leaves its page for the one above it.
const gone = computed(() => {
  if (result.value === null) return 'session'
  return result.value && props.objectId && !object.value ? 'object' : undefined
})
watch(gone, (what) => {
  if (what) route.parent(what === 'object' ? props.id : undefined, true)
})

const granting = ref(false)
const defaults = ref(false)
useFeatureHeader(() => {
  const title = session.value?.name || t('automation.viewSessions')
  if (object.value)
    return {
      title: object.value.name,
      hideCounts: true,
      back: { label: title, onClick: () => route.parent(props.id) },
    }
  return {
    title,
    hideCounts: true,
    back: { label: t('automation.viewSessions'), onClick: () => route.parent() },
    primary:
      session.value && !session.value.ended
        ? {
            kind: 'button',
            icon: 'i-lucide-plus',
            label: t('automation.grantDialog.title'),
            onClick: () => (granting.value = true),
          }
        : undefined,
  }
})
</script>

<template>
  <FeaturePage :key="object?.id">
    <template #status>
      <FeatureFailure v-if="failure && session" compact :error="failure" @retry="refresh" />
    </template>
    <FeatureFailure v-if="failure && !session" :error="failure" @retry="refresh" />
    <FeatureSkeleton v-else-if="!session" variant="card" :rows="1" />
    <template v-else>
      <AutomationObjectCard v-if="object" :session="session" :item="object" detail />
      <template v-else>
        <AutomationSessionCard :session="session" detail />
        <FeatureGroup
          rule
          :title="t('automation.objects') + ' · ' + objects.length"
          :empty="objects.length ? undefined : t('automation.emptyRules')"
        >
          <template v-if="!session.ended" #actions>
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              class="ms-auto"
              icon="i-lucide-sliders-horizontal"
              :label="t('automation.defaults')"
              @click="defaults = true"
            />
          </template>
          <div class="feature-cards">
            <AutomationObjectCard
              v-for="item in objects"
              :key="item.id"
              :session="session"
              :item="item"
              @open="route.feature('automation', id, item.id)"
            />
          </div>
        </FeatureGroup>
        <template v-if="!session.ended">
          <AutomationPermissions v-if="defaults" :session="session" @close="defaults = false" />
          <AutomationGrantDialog v-if="granting" :session="session" @close="granting = false" />
        </template>
      </template>
      <FeatureGroup
        :title="t('automation.timeline') + ' · ' + dots.length"
        rule
        :empty="dots.length ? undefined : t('automation.noEvents')"
      >
        <template v-if="dots.length" #actions>
          <SegmentedControl
            v-model="mode"
            class="ms-auto"
            :items="timelineModes()"
            :label="t('automation.timeline')"
          />
        </template>
        <AutomationTimeline :dots="dots" :mode="mode" />
      </FeatureGroup>
    </template>
  </FeaturePage>
</template>
