import { computed, ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import InstanceDialog from '../../components/instances/InstanceDialog.vue'
import InstanceShareDialog from '../../components/instances/InstanceShareDialog.vue'
import { t } from '../../plugins/i18n.ts'
import { useSessionStore } from '../../stores/session.ts'
import { ask, confirmAction } from '../dialogs.ts'
import { instanceBuild } from './instance-builds.ts'
import { activeInstance, instances, removeInstance, selectInstance } from './instances.ts'

/** A menu that lists instances is as wide as their names need, within the screen. */
export const instanceMenuClass =
  'instance-menu min-w-[min(12.5rem,calc(var(--mobile-width,var(--ui-viewport-width))-1.5rem))] max-w-[min(20rem,calc(var(--mobile-width,var(--ui-viewport-width))-1.5rem))]'

/** The instances of this browser to switch to, and what can be done with the current one. */
export function useInstanceMenu() {
  const session = useSessionStore()
  /** The work on the current instance is being stored before another takes its place. */
  const switching = ref(false)
  async function switchTo(id: string) {
    switching.value = true
    try {
      if (await session.canLeave()) selectInstance(id)
    } finally {
      switching.value = false
    }
  }
  // Removing forgets this browser's sign-in and preferences for the instance; it asks first.
  function remove() {
    const { id, name } = activeInstance.value
    void confirmAction({
      title: t('instances.removeTitle'),
      description: name,
      button: t('instances.removeButton'),
      danger: true,
      submit: async () => {
        if (await session.canLeave()) removeInstance(id)
      },
    })
  }
  const items = computed<DropdownMenuItem[][]>(() => [
    instances.value.map((instance) => ({
      label: instance.name,
      type: 'checkbox' as const,
      server: instanceBuild(instance),
      checked: instance.id === activeInstance.value.id,
      onSelect: () => void switchTo(instance.id),
    })),
    [
      { label: t('instances.add'), onSelect: () => void ask(InstanceDialog) },
      // What it shares names the account, which is known once signed in.
      ...(session.authenticated
        ? [{ label: t('instances.share'), onSelect: () => void ask(InstanceShareDialog) }]
        : []),
      {
        label: t('instances.edit'),
        onSelect: () => void ask(InstanceDialog, { instance: activeInstance.value }),
      },
      {
        label: t('instances.remove'),
        disabled: !!activeInstance.value.builtin,
        onSelect: remove,
      },
    ],
  ])
  return { items, switching }
}
