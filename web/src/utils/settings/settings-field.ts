/** The label that starts a section of settings, on its divider. */
export const settingsSeparator = { root: 'my-1', label: 'text-xs text-muted font-normal' }

/** Every drop-down of a settings page is as wide as the next; the page is their size container. */
export const settingsSelect = {
  color: 'neutral',
  class: 'w-48 max-w-[calc(100cqi-6rem)]',
  ui: { content: 'min-w-max' },
} as const
