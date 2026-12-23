import RichPasteDialog from '../../components/terminal/RichPasteDialog.vue'
import WindowContentDialog from '../../components/terminal/WindowContentDialog.vue'
import type { ChosenPaste, RichPaste } from '../../utils/terminal/rich-paste.ts'
import { ask } from '../dialogs.ts'

/** Find the files and links on a window's screen. */
export const scanWindowContent = (target: { terminalId: string; name: string }) =>
  ask<void>(WindowContentDialog, { target })
/** Choose the form a rich paste takes in a terminal, or in a note with `room` for that much text. */
export const chooseRichPaste = (paste: RichPaste, signal: AbortSignal, room?: number) =>
  ask<ChosenPaste>(RichPasteDialog, { paste, room }, signal)
