// What a global Feature page (Assets, Automation) puts into the one application header: its title
// and count, an optional back button, icon dropdowns, overflow items merged into the header's own
// menu, and at most one primary action. A compact list inside a terminal never touches this.
import { inject, onScopeDispose, provide, shallowRef, watchEffect, type InjectionKey } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'

export interface FeatureHeaderMenu {
  key: string
  icon: string
  label: string
  /** Highlights the trigger with a dot, as Overview's filter does when hiding rows. */
  active?: boolean
  items: DropdownMenuItem[] | DropdownMenuItem[][]
}

/** The one thing a page offers first: a button, or a menu of ways to do it. */
export type HeaderPrimaryAction =
  | {
      kind: 'button'
      icon: string
      label: string
      disabled?: boolean
      onClick: () => void
    }
  | {
      kind: 'menu'
      icon: string
      label: string
      disabled?: boolean
      items: DropdownMenuItem[]
    }

export interface FeatureHeader {
  title: string
  /** How much the page holds, beside its title. */
  count?: string
  back?: { label: string; onClick: () => void }
  menus?: FeatureHeaderMenu[]
  /** Groups merged into the header's existing `...` menu before mobile Connections. */
  more?: DropdownMenuItem[][]
  primary?: HeaderPrimaryAction
}

/** Token-guarded header state owned by the canvas scene, so unmount never clears a newer page. */
export function createFeatureHeader() {
  const current = shallowRef<FeatureHeader>()
  let owner: symbol | undefined

  function set(token: symbol, header: FeatureHeader) {
    owner = token
    current.value = header
  }
  function clear(token: symbol) {
    if (owner !== token) return
    owner = undefined
    current.value = undefined
  }
  return { current, set, clear }
}

export type FeatureHeaderController = ReturnType<typeof createFeatureHeader>

const featureHeaderKey: InjectionKey<FeatureHeaderController> = Symbol('feature-header')

export function provideFeatureHeader(controller: FeatureHeaderController) {
  provide(featureHeaderKey, controller)
}

/** Registers a global Feature page's header controls for as long as the page is mounted. */
export function useFeatureHeader(header: () => FeatureHeader | undefined) {
  const controller = inject(featureHeaderKey, undefined)
  if (!controller) return
  const token = Symbol('feature-header')
  watchEffect(() => {
    const value = header()
    if (value) controller.set(token, value)
    else controller.clear(token)
  })
  onScopeDispose(() => controller.clear(token))
}
