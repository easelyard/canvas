import { onScopeDispose, shallowReactive, watch } from 'vue'
import { useToast, type Toast } from '@nuxt/ui/composables/useToast'

/** Owners of toasts that may lose their reason while shown; such a toast's id is `<owner>:…`. */
const owners = ['notification', 'card-removal', 'automation-edit'] as const
type ToastOwner = (typeof owners)[number]
/** The toast that offers an update of the app. */
export const updateToast = 'pwa-update'
/** Ordinary toasts shown at once. An offer, to undo or to update, is never pushed out, so it does not count. */
const maxOrdinary = 4

const rules = shallowReactive(new Map<ToastOwner, (toast: Toast) => boolean>())
const ownerOf = (toast: Toast) => owners.find((owner) => String(toast.id).startsWith(`${owner}:`))

/** An owner says which of its toasts still stand; without their owner none does. */
export function guardToasts(owner: ToastOwner, accepts: (toast: Toast) => boolean) {
  rules.set(owner, accepts)
  onScopeDispose(() => {
    if (rules.get(owner) === accepts) rules.delete(owner)
  })
}

function standing(toasts: Toast[]) {
  const kept = toasts.filter((toast) => {
    const owner = ownerOf(toast)
    return !owner || rules.get(owner)?.(toast)
  })
  const isUndo = (toast: Toast) =>
    ownerOf(toast) === 'card-removal' || ownerOf(toast) === 'automation-edit'
  const isUpdate = (toast: Toast) => toast.id === updateToast
  const ordinary = kept.filter((toast) => !isUndo(toast) && !isUpdate(toast)).slice(-maxOrdinary)
  return [
    ...kept.filter((toast) => isUpdate(toast) || ordinary.includes(toast)),
    ...kept.filter(isUndo),
  ]
}

/**
 * Decides what the toaster shows. Nuxt UI publishes a toast a tick after it is added, so each is
 * asked about as it appears, not only as it is raised.
 */
export function useToastGuard() {
  const { toasts } = useToast()
  watch(
    [toasts, rules],
    ([current]) => {
      const next = standing(current)
      if (next.length !== current.length || next.some((toast, index) => toast !== current[index]))
        toasts.value = next
    },
    { flush: 'sync' },
  )
}
