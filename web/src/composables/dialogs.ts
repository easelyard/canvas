import type { Component } from 'vue'
import { useOverlay } from '@nuxt/ui/composables/useOverlay'
import ActionDialog from '../components/ActionDialog.vue'

/**
 * Open a dialog that answers a question. Resolves with what it closed with, or with nothing when
 * dismissed or when `signal` ends what it was about.
 */
export async function ask<T>(
  component: Component,
  props: object = {},
  signal?: AbortSignal,
): Promise<T | undefined> {
  if (signal?.aborted) return undefined
  // Dialogs belong to this window, and a card in picture-in-picture may have asked from another.
  window.focus()
  const dialog = useOverlay().create(component, { destroyOnClose: true })
  const close = () => dialog.close()
  signal?.addEventListener('abort', close)
  try {
    return (await dialog.open(props)) as T | undefined
  } finally {
    signal?.removeEventListener('abort', close)
  }
}

export interface ActionRequest {
  title: string
  description?: string
  /** With a label the dialog asks for one name; without, it only confirms. */
  label?: string
  remember?: { label: string; save(): void }
  optional?: boolean
  maxlength?: number
  value?: string
  danger?: boolean
  button: string
  /** What declining is called, where "Cancel" would not say. */
  cancel?: string
  submit(value: string): Promise<unknown>
  /** A second way to go on, beside the first: discarding where the first saves, say. */
  alternative?: { button: string; danger?: boolean; submit(): Promise<unknown> }
}
/** Confirm an action, optionally naming its result. Resolves true once it has been done. */
export const confirmAction = (request: ActionRequest) => ask<boolean>(ActionDialog, request)
