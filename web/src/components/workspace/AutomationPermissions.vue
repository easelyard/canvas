<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import SegmentedControl from '../SegmentedControl.vue'
import { provideSegmentedFit } from '../../composables/settings/segmented-fit'
import { settingsField } from '../../utils/settings/settings-field'
import UButton from '@nuxt/ui/components/Button.vue'
import {
  permissions,
  defaultDecision,
  type Permission,
  type Decision,
} from '../../../../shared/operations'
import type { AutomationSessionView } from '../../../../shared/automation'
import type { AutomationObject } from '../../utils/workspace/automation-objects'
import { decisionFor, saveRules } from '../../composables/workspace/object-access'
import { isId } from '../../../../shared/ids'
import { useWindowPlace } from '../../composables/workspace/window-place'
import { notify } from '../../composables/notify'
import UModal from '../CanvasModal.vue'

const props = defineProps<{ session: AutomationSessionView; item?: AutomationObject }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
provideSegmentedFit()
const open = ref(false)
const place = useWindowPlace()
const choices = computed(() => [
  { value: 'default' as const, label: t('terminal.settings.inherit') },
  ...(['allow', 'ask', 'deny'] as const).map((value) => ({
    value,
    label: t('automation.' + value),
  })),
])
const title = computed(() => t(props.item ? 'automation.morePermissions' : 'automation.defaults'))
const fields = computed(() => {
  const { session, item } = props
  const available = permissions.filter((op) => {
    if (!item) return true
    switch (item.kind) {
      case 'note':
        return op.startsWith('notes.') && !['notes.ls', 'notes.create', 'notes.manage'].includes(op)
      case 'asset':
        return op.startsWith('assets.')
      case 'canvas':
        return (
          op === 'notes.create' ||
          op === 'notes.manage' ||
          (op.startsWith('canvases.') &&
            !['canvases.ls', 'canvases.create', 'canvases.manage'].includes(op))
        )
      case 'terminal':
        return (
          ['composer', 'terminals.resize', 'terminals.rename', 'terminals.close'].includes(op) ||
          (/^(recording|dashcam|live)\./.test(op) && op !== 'live.servers')
        )
    }
  })
  function field(operation: Permission, scope?: string, description?: string) {
    const base = defaultDecision(session.preset, operation)
    const disabled = base === 'deny'
    const rule = session.rules?.find((r) => r.operation === operation && r.scope === scope)
    return {
      operation,
      scope,
      description,
      label: t('automation.ops.' + operation.replace('.', '_')),
      value: disabled ? ('deny' as const) : (rule?.decision ?? ('default' as const)),
      inherited: disabled || rule ? undefined : scope ? decisionFor(session, operation) : base,
      disabled,
    }
  }
  // A session approval for creating terminals applies only to its runtime.
  return available.flatMap((operation) => {
    const rows = [field(operation, item?.id)]
    if (!item && (operation === 'terminals.create' || operation === 'terminals.manage')) {
      for (const rule of session.rules ?? []) {
        if (rule.operation !== operation || !rule.scope || !isId('runtime', rule.scope)) continue
        const runtime = place({ runtimeId: rule.scope })
        if (runtime.kind === 'connection') rows.push(field(operation, rule.scope, runtime.name))
      }
    }
    return rows
  })
})
function change(operation: Permission, scope: string | undefined, value: Decision | 'default') {
  void saveRules(props.session.id, scope, [
    { operation, decision: value === 'default' ? null : value },
  ]).catch(notify.error)
}
</script>
<template>
  <UButton
    v-if="item"
    color="neutral"
    variant="link"
    class="w-fit p-0"
    size="xs"
    :label="title"
    trailing-icon="i-lucide-chevron-right"
    @click="open = true"
  />
  <UModal
    v-if="!item || open"
    :open="true"
    :title="title"
    :description="item?.name"
    :ui="{ content: '[--dialog-width:32rem]' }"
    @update:open="
      (value) => {
        if (!value) {
          open = false
          emit('close')
        }
      }
    "
  >
    <template #body>
      <p v-if="session.preset === 'view'" class="mb-3 text-xs text-muted">
        {{ t('automation.viewOnly') }}
      </p>
      <div class="grid gap-3">
        <UFormField
          v-for="field in fields"
          :key="field.operation + (field.scope ?? '')"
          :description="field.description"
          :label="field.label"
          orientation="horizontal"
          :ui="settingsField"
          :title="field.label"
        >
          <SegmentedControl
            :model-value="field.value"
            :items="choices"
            :label="field.label"
            :inherited="field.inherited"
            :inert="field.disabled || undefined"
            :class="{ 'opacity-50': field.disabled }"
            @update:model-value="change(field.operation, field.scope, $event)"
          />
        </UFormField>
      </div>
    </template>
  </UModal>
</template>
