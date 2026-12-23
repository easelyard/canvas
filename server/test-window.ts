// Test fixtures: a native window that shows and signals whatever a test sets on its channels.
import { Events, Latest } from './channels.ts'
import type { FrameData } from './herdr/wire.ts'
import type { Screen, TransportExit, WindowTransport } from './transport.ts'
import type { NativeNotification } from '../shared/notification.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'

/** A window's transport and the channels behind it. */
export function fakeTransport() {
  const channels = {
    screen: new Latest<Screen>(),
    painted: new Latest<WindowMetadata>(),
    metadata: new Latest<WindowMetadata>(),
    paneFocus: new Latest<string | undefined>(),
    snapshots: new Latest<void>(),
    copies: new Events<string>(),
    bells: new Events<string | undefined>(),
    notifications: new Events<NativeNotification>(),
    exit: new Latest<TransportExit>(),
  }
  const proc: WindowTransport = {
    ...channels,
    completionSnapshot: () => undefined,
    completionFence: async () => undefined,
    paneMap: async () => undefined,
    workingDirectory: () => undefined,
    paneContext: () => undefined,
    paneAction: async () => undefined,
    write() {},
    resize() {},
    kill() {},
  }
  return { channels, proc }
}

/** A grid of unstyled cells that shows `text` from its first cell on. */
export const textGrid = (text: string, width: number, height: number): FrameData => ({
  width,
  height,
  cells: Array.from({ length: width * height }, (_, index) => ({
    symbol: text[index] ?? ' ',
    fg: 0,
    bg: 0,
    modifier: 0,
    skip: false,
    hyperlink: null,
  })),
  hyperlinks: [],
  cursor: null,
  graphics: Buffer.alloc(0),
})
