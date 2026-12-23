<script setup lang="ts">
import { computed } from 'vue'
import AutomationSession from '../components/automation/AutomationSession.vue'
import AutomationSessions from '../components/automation/AutomationSessions.vue'
import { useAutomationSessions } from '../composables/automation/automation'

// The sessions, or one of them. The list stays read while one is open: it opens with what its card
// showed, and leaving it comes back to the same page of the list.
const props = defineProps<{ focus?: string; objectId?: string }>()
const { page, size, result, pending, failure, refresh } = useAutomationSessions()
const listed = computed(() => result.value?.items.find((session) => session.id === props.focus))
</script>

<template>
  <AutomationSession v-if="focus" :id="focus" :key="focus" :object-id="objectId" :listed="listed" />
  <AutomationSessions
    v-else
    v-model:page="page"
    v-model:size="size"
    :list="result"
    :pending="pending"
    :failure="failure"
    @retry="refresh"
  />
</template>
