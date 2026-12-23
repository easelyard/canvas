import AddWindowsDialog from '../../components/workspace/AddWindowsDialog.vue'
import CanvasNameDialog from '../../components/workspace/CanvasNameDialog.vue'
import type { Canvas } from '../../api/types.ts'
import { ask } from '../dialogs.ts'

/** Name a new canvas or rename one. Resolves with the id of a canvas it created. */
export const editCanvasName = (canvas?: Canvas) => ask<string>(CanvasNameDialog, { canvas })
/** Choose windows for the canvas being shown. Resolves with that canvas's id. */
export const addWindows = (request: { canvas: Canvas }) => ask<string>(AddWindowsDialog, request)
