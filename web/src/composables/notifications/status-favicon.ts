import { onScopeDispose, watch } from 'vue'
import type { ProgramStatus } from '../../../../shared/status.ts'
import canvasIcon from '../../../public/icons/canvas.svg?raw'

// The favicon is a standalone SVG on a permanently dark tile.
const colors: Record<ProgramStatus, string> = {
  attention: '#f38ba8',
  working: '#f9e2af',
  done: '#94e2d5',
  idle: '#a6e3a1',
  unknown: '#6c7086',
}
const plainIcon = `${import.meta.env.BASE_URL}icons/canvas.svg`

function statusIcon(status: ProgramStatus) {
  const dot = `<circle cx="51" cy="51" r="11" fill="${colors[status]}" stroke="#15191d" stroke-width="4"/>`
  return `data:image/svg+xml,${encodeURIComponent(canvasIcon.replace('</svg>', `${dot}</svg>`))}`
}

/** The browser tab's icon carries the agents' status as a dot. */
export function useStatusFavicon(status: () => ProgramStatus | undefined) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) return
  watch(
    status,
    (value) => {
      link.href = value ? statusIcon(value) : plainIcon
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    link.href = plainIcon
  })
}
