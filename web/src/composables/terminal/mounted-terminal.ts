import { computed, onMounted, shallowRef, watch, type Ref } from 'vue'
import { captureToolbarHeight } from '../../../../shared/capture.ts'
import { defaultTerminalCell } from '../../../../shared/settings.ts'
import { normalTerminalGrid } from '../../../../shared/window-size.ts'
import type { TerminalData } from '../../api/types.ts'
import { terminalStarts } from '../../utils/terminal/terminal-starts.ts'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import { useCardWindow } from '../document-focus.ts'
import { capturedApp } from './capture.ts'
import { mountTerminal, type CardView, type TerminalHandle } from './terminal-mount.ts'
import { initialStatus, type TerminalStatus } from './terminal-session.ts'
import type { TerminalSettings } from './terminal-settings.ts'
import { cachedTerminalView, hasTerminalFrame } from './terminals.ts'

export type MountedTerminal = ReturnType<typeof useMountedTerminal>

/** The terminal a card shows in `host`: whether it may be there, its handle and its status. */
export function useMountedTerminal(
  host: Readonly<Ref<HTMLElement | null | undefined>>,
  data: () => TerminalData,
  settings: Readonly<Ref<TerminalSettings>>,
) {
  const scene = useCanvasScene()
  // A card adopting a painted terminal shows it from its first render.
  const adopted = hasTerminalFrame(data())
  const status = shallowRef<TerminalStatus>({
    ...initialStatus(),
    ...(adopted && { status: 'connected', screenReady: true }),
  })
  const terminal = shallowRef<TerminalHandle>()

  const connected = computed(() => status.value.status === 'connected')
  const closed = computed(() => data().closed || status.value.status === 'closed')
  /** The card has a terminal to show: a live one, or the last screen of one that is gone. */
  const kept = computed(() => {
    const { available, runtimeOffline, terminalId } = data()
    const reconnecting = status.value.status === 'connecting' && !!status.value.retryAttempt
    return (
      (closed.value && !!cachedTerminalView(terminalId)) ||
      available ||
      (runtimeOffline && (connected.value || reconnecting))
    )
  })
  /** Another view of the window, here or in another browser, is maximized. */
  const elsewhere = computed(() => {
    const { presentation } = status.value
    return !!presentation?.maximized && (!presentation.owned || !data().focus)
  })
  const detached = useCardWindow() !== window
  /** The view types with Canvas's touch keyboard; a picture-in-picture window with the system's. */
  const touchKeyboard = computed(() => data().mobile && data().focus && !detached)
  const app = computed(() => capturedApp(data().terminalId))
  const appShowing = computed(
    () => !!app.value?.visible && !closed.value && !elsewhere.value && connected.value,
  )
  // A new card size is known here at once: the frame of the old one is covered until the window
  // has taken it, with nothing uncovered between the end of a drag and the new frame.
  const view = computed<CardView>(() => ({
    cardGrid: normalTerminalGrid(
      scene.workspace.windowSize(data().terminalId),
      scene.workspace.settings?.terminalCell ?? defaultTerminalCell(),
      app.value ? captureToolbarHeight : 0,
    ),
    settings: settings.value,
    editing: !data().focus && scene.layout.editing.value,
    appShowing: appShowing.value,
    closed: data().closed,
  }))
  watch(view, (value) => terminal.value?.update(value), { flush: 'sync' })

  let ownedPresentation = false
  function start(element: HTMLElement) {
    const { focus, mobile } = data()
    const inView = () => {
      const box = element.getBoundingClientRect()
      return (
        box.bottom > 0 &&
        box.right > 0 &&
        box.top < element.ownerDocument.documentElement.clientHeight &&
        box.left < element.ownerDocument.documentElement.clientWidth
      )
    }
    return terminalStarts.request(focus || hasTerminalFrame(data()), inView, (place) => {
      terminal.value = mountTerminal(
        element,
        data(),
        { magnified: focus, mobile },
        view.value,
        (state) => {
          const superseded = ownedPresentation && state.presentation && !state.presentation.owned
          ownedPresentation = focus && state.presentation?.owned === true
          status.value = state
          // The next terminal starts once this one has painted or failed. One outside the
          // view receives no frame until it is scrolled to, and does not hold a place.
          if (
            state.screenReady ||
            (state.status !== 'connecting' && (state.status !== 'connected' || !inView()))
          )
            place.done()
          if (superseded) {
            if (scene.pip.holds(data().terminalId)) scene.pip.close()
            else void scene.focus.restore()
          }
        },
      )
      // The status it just reported decides whether the app shows.
      terminal.value.update(view.value)
    })
  }

  let returning = true
  onMounted(() => (returning = !host.value))
  watch(
    [host, () => data().mobile],
    ([element], _previous, onCleanup) => {
      if (!element) return
      const place = start(element)
      onCleanup(() => {
        place.cancel()
        terminal.value?.dispose()
        terminal.value = undefined
      })
      // A touch terminal is all there is to use on its screen, so it takes focus back with its view.
      if (returning && touchKeyboard.value)
        scene.focus.requestFocus({ kind: 'terminal', id: data().terminalId }, 'maximized')
      returning = true
    },
    { flush: 'post' },
  )

  return {
    status,
    terminal,
    adopted,
    connected,
    closed,
    kept,
    elsewhere,
    touchKeyboard,
    app,
    appShowing,
  }
}
