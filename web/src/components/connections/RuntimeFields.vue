<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import type { RuntimeHealth } from '../../composables/connections/connection-probe'
import { runtimeKind, runtimeMeta } from '../../utils/connections/connection-display'
import {
  defaultRuntimeName,
  runtimeProblems,
  type RuntimeDraft,
} from '../../utils/connections/connection-draft'
import SegmentedControl from '../SegmentedControl.vue'
import DraftField from './DraftField.vue'

// One runtime of the connection being edited.
const { disabled, autofocus } = defineProps<{
  health?: RuntimeHealth
  /** Start in the name, with its text selected. */
  autofocus?: boolean
  disabled?: boolean
}>()
const runtime = defineModel<RuntimeDraft>({ required: true })
const emit = defineEmits<{ remove: [] }>()
const { t } = useI18n()
const name = computed(() => runtime.value.name.trim())
const meta = computed(() => runtimeMeta(runtime.value))
const problems = computed(() => runtimeProblems(runtime.value))
const kinds = computed(() =>
  (['hc', 'herdr'] as const).map((value) => ({
    value,
    label: runtimeKind(value),
    disabled: disabled,
  })),
)
/** A runtime that still has its kind's default name takes the new kind's. */
const kind = computed({
  get: () => runtime.value.runtime,
  set(value) {
    if (name.value === defaultRuntimeName[kind.value])
      runtime.value.name = defaultRuntimeName[value]
    runtime.value.runtime = value
  },
})
function selectText({ target }: FocusEvent) {
  if (autofocus && target instanceof HTMLInputElement) target.select()
}
</script>

<template>
  <div class="runtime-draft">
    <div class="flex items-center gap-2">
      <div class="flex min-w-0 flex-1 items-center gap-2 text-left">
        <UIcon name="i-lucide-server" class="size-4 shrink-0 text-dimmed" />
        <span class="flex min-w-0 flex-col">
          <span class="truncate text-sm font-medium" :class="{ 'text-muted': !name }">
            {{ name || t('app.runtimeName') }}
          </span>
          <span class="truncate text-xs text-dimmed" :title="meta">{{ meta }}</span>
        </span>
      </div>
      <span
        v-if="health"
        class="max-w-[40%] truncate text-xs"
        :class="health.state === 'failed' ? 'text-error' : 'text-muted'"
        :title="health.title || health.text"
      >
        {{ health.text }}
      </span>
      <UButton
        icon="i-lucide-trash"
        color="neutral"
        variant="ghost"
        size="xs"
        :disabled="disabled"
        :title="t('app.removeRuntime')"
        :aria-label="t('app.removeRuntime')"
        @click="emit('remove')"
      />
    </div>
    <SegmentedControl v-model="kind" :items="kinds" :label="t('app.runtimeType')" class="w-full" />
    <DraftField :label="t('app.runtimeName')" :problem="problems.name" required>
      <UInput
        v-model="runtime.name"
        name="runtimeName"
        maxlength="100"
        class="w-full"
        :autofocus="autofocus"
        @focus.once="selectText"
      />
    </DraftField>
    <div class="runtime-fields">
      <DraftField :label="t('app.session')" :problem="problems.herdrSession">
        <UInput v-model="runtime.herdrSession" name="herdrSession" maxlength="64" class="w-full" />
      </DraftField>
      <DraftField :label="t('app.socketPath')" :problem="problems.herdrSocket">
        <UInput
          v-model="runtime.herdrSocket"
          name="herdrSocket"
          maxlength="1000"
          :placeholder="kind === 'hc' ? '/path/to/core.sock' : '/path/to/herdr.sock'"
          class="w-full"
        />
      </DraftField>
    </div>
  </div>
</template>

<style scoped>
.runtime-draft {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
.runtime-draft :deep([role='tablist']) {
  background: var(--ui-bg-accented);
}
.runtime-fields {
  display: grid;
  gap: 0.5rem;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
}
</style>
