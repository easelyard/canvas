import type { Component } from 'vue'
import { useOverlay } from '@nuxt/ui/composables/useOverlay'
import ActionDialog from '../components/ActionDialog.vue'

/** Open a dialog that answers a question; resolves with what it closed with. */
export function ask<T>(component: Component, props: object = {}): Promise<T | undefined> {
  return useOverlay().create(component, { destroyOnClose: true }).open(props) as Promise<
    T | undefined
  >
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
