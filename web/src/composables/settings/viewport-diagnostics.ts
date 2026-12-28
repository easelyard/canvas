import { systemKeyboardVisible } from '../terminal/mobile-keyboard.ts'
import type { GlobalSettings } from '../../../../shared/settings.ts'
import {
  developerMode,
  viewportFit,
  interactiveWidget,
  viewportPolicy,
  viewportReloadRequired,
} from '../developer-mode.ts'
import { cutoutPosition, cutoutWidth } from '../display-cutout.ts'
import { languagePreference, locale } from '../../plugins/i18n.ts'
import { keepScreenAwake, screenWakeLockState } from '../screen-wake-lock.ts'
import {
  keyboardLockState,
  keyboardLockUnavailableReason,
  keyboardLockError,
} from '../terminal/terminal-keyboard-lock.ts'
import { inputMode, isMobileLayout, type MobileCapabilities } from '../mobile-layout.ts'
import { uiScale } from '../ui-scale.ts'

const round = (value: number) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null)
const rectOf = (value: DOMRect | DOMRectReadOnly) => ({
  x: round(value.x),
  y: round(value.y),
  width: round(value.width),
  height: round(value.height),
})
const query = (selector: string) => document.querySelector<HTMLElement>(selector)
const cssNumber = (element: Element, property: string) =>
  round(parseFloat(getComputedStyle(element).getPropertyValue(property)))
const paddingOf = (element: Element) =>
  Object.fromEntries(
    ['top', 'right', 'bottom', 'left'].map((side) => [side, cssNumber(element, `padding-${side}`)]),
  )
const geometryOf = (element: Element | null) =>
  element ? { rect: rectOf(element.getBoundingClientRect()), padding: paddingOf(element) } : null

function probeViewport(boundsSupported: boolean, boundsOpen: boolean, bounds: HTMLElement | null) {
  const probe = document.createElement('i')
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText =
    'all:initial;position:fixed;inset:0;zoom:calc(1 / var(--ui-zoom,1));visibility:hidden;pointer-events:none;box-sizing:border-box;contain:strict'
  try {
    document.body.append(probe)
    const fixed = rectOf(probe.getBoundingClientRect())
    probe.style.bottom = 'auto'
    probe.style.height = '100dvh'
    const dynamic = rectOf(probe.getBoundingClientRect())
    probe.style.height = '0'
    probe.style.padding =
      'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'
    const safeArea = paddingOf(probe)
    probe.style.padding = '0'
    const dimensions = ['top', 'right', 'bottom', 'left', 'width', 'height']
    for (const dimension of dimensions)
      probe.style.setProperty(dimension, `env(keyboard-inset-${dimension}, 0px)`)
    const keyboardInsets = Object.fromEntries(
      dimensions.map((dimension) => [dimension, cssNumber(probe, dimension)]),
    )
    return {
      fixed,
      dynamic,
      safeArea,
      keyboardInsets,
      bounds: {
        supported: boundsSupported,
        open: boundsOpen,
        rect: boundsOpen && bounds ? rectOf(bounds.getBoundingClientRect()) : null,
      },
    }
  } finally {
    probe.remove()
  }
}

function inputCapabilities(device: Navigator & Pick<MobileCapabilities, 'userAgentData'>) {
  return {
    coarsePointer: matchMedia('(pointer: coarse)').matches,
    noHover: matchMedia('(hover: none)').matches,
    touchPoints: device.maxTouchPoints,
    userAgent: device.userAgent,
    platform: device.platform,
    userAgentData: device.userAgentData
      ? { mobile: device.userAgentData.mobile, platform: device.userAgentData.platform }
      : undefined,
  }
}

function settingsReport(
  settings: GlobalSettings | null | undefined,
  capabilities: ReturnType<typeof inputCapabilities>,
) {
  return {
    developerMode: developerMode.value,
    viewportFit: viewportFit.value,
    interactiveWidget: interactiveWidget.value,
    displayCutout: { position: cutoutPosition.value, width: cutoutWidth.value },
    language: { preference: languagePreference.value, resolved: locale.value },
    inputMode: {
      preference: inputMode.value,
      resolved: isMobileLayout(capabilities, inputMode.value) ? 'touch' : 'keyboard',
    },
    uiScale: uiScale.value,
    keepScreenAwake: keepScreenAwake.value,
    contentFont: settings?.contentFont || null,
  }
}

function screenReport() {
  return {
    width: round(screen.width),
    height: round(screen.height),
    availableWidth: round(screen.availWidth),
    availableHeight: round(screen.availHeight),
  }
}

function viewportReport(visual: VisualViewport | null) {
  return {
    layout: { width: round(innerWidth), height: round(innerHeight) },
    client: {
      width: round(document.documentElement.clientWidth),
      height: round(document.documentElement.clientHeight),
    },
    visual: visual
      ? {
          width: round(visual.width),
          height: round(visual.height),
          top: round(visual.offsetTop),
          left: round(visual.offsetLeft),
          pageTop: round(visual.pageTop),
          pageLeft: round(visual.pageLeft),
          scale: round(visual.scale),
        }
      : null,
    scroll: { x: round(scrollX), y: round(scrollY) },
    dpr: round(devicePixelRatio),
  }
}

function elementsReport() {
  return {
    app: geometryOf(query('.app-shell')),
    overlay: geometryOf(query('.focus-overlay')),
    card: geometryOf(query('.focus-overlay > .terminal-card')),
    header: geometryOf(query('.focus-overlay .terminal-header')),
    helper: geometryOf(query('.focus-overlay .mobile-keyboard')),
  }
}

function appliedReport(app: HTMLElement | null, appBox: DOMRect | undefined) {
  if (!appBox) return null
  return {
    width: round(appBox.width),
    height: round(appBox.height),
    top: round(appBox.top),
    left: round(appBox.left),
    sizing:
      viewportPolicy.value.interactiveWidget === 'resizes-visual' &&
      app?.classList.contains('mobile-layout')
        ? 'visual-viewport'
        : viewportPolicy.value.interactiveWidget === 'overlays-content'
          ? 'css-keyboard-inset'
          : 'css',
  }
}

type VirtualKeyboardLike = { boundingRect: DOMRectReadOnly; overlaysContent?: boolean }

function keyboardReport(keyboard: VirtualKeyboardLike | undefined) {
  return {
    requested:
      query('.focus-overlay .card-header-actions button[aria-pressed]')?.getAttribute(
        'aria-pressed',
      ) === 'true',
    visible: systemKeyboardVisible.value,
    virtual: keyboard
      ? { rect: rectOf(keyboard.boundingRect), overlaysContent: keyboard.overlaysContent === true }
      : null,
    dock: geometryOf(query('.focus-overlay .mobile-key-dock')),
  }
}

function focusReport(active: Element | null, input: HTMLElement | null) {
  return {
    active: active === input ? 'mobile-input' : active === document.body ? 'body' : 'other',
    editable: input?.isContentEditable === true,
    inputMode:
      input?.inputMode === 'text' ? 'text' : input?.inputMode === 'none' ? 'none' : 'other',
  }
}

function fullscreenLabel(fullscreen: Element | null, app: HTMLElement | null) {
  if (!fullscreen) return 'none'
  if (fullscreen === document.documentElement) return 'document'
  return fullscreen === app ? 'app' : 'other'
}

/** Explicit, local-only geometry and viewport policy. No terminal content or identity. */
export function collectViewportDiagnostics(settings?: GlobalSettings | null) {
  const app = query('.app-shell'),
    input = query('.focus-overlay .terminal-mobile-input')
  const visual = window.visualViewport,
    active = document.activeElement,
    fullscreen = document.fullscreenElement
  const device = navigator as Navigator & Pick<MobileCapabilities, 'userAgentData'>
  const capabilities = inputCapabilities(device)
  const keyboard = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike })
    .virtualKeyboard
  const appBox = app?.getBoundingClientRect()
  const bounds = query('.viewport-bounds-probe')
  const boundsSupported = typeof HTMLElement.prototype.showPopover === 'function'
  const boundsOpen = boundsSupported && bounds?.matches(':popover-open') === true
  const probes = probeViewport(boundsSupported, boundsOpen, bounds)
  return {
    version: 3,
    settings: settingsReport(settings, capabilities),
    browser: {
      userAgent: navigator.userAgent,
      secureContext: window.isSecureContext,
      platform: capabilities.platform,
      userAgentData: capabilities.userAgentData || null,
      inputCapabilities: {
        coarsePointer: capabilities.coarsePointer,
        noHover: capabilities.noHover,
        touchPoints: capabilities.touchPoints,
      },
    },
    screen: screenReport(),
    wakeLock: screenWakeLockState.value,
    keyboardLock: {
      state: keyboardLockState.value,
      unavailableReason: keyboardLockUnavailableReason.value || null,
      error: keyboardLockError.value || null,
    },
    viewportPolicy: {
      ...viewportPolicy.value,
      reloadRequired: viewportReloadRequired.value,
      meta: document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content || null,
    },
    fullscreen: fullscreenLabel(fullscreen, app),
    viewport: viewportReport(visual),
    probes,
    elements: elementsReport(),
    applied: appliedReport(app, appBox),
    keyboard: keyboardReport(keyboard),
    focus: focusReport(active, input),
  }
}
