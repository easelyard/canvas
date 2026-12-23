import AddWindowsDialog from '../../components/workspace/AddWindowsDialog.vue'
import BackgroundDialog from '../../components/workspace/BackgroundDialog.vue'
import CanvasMembershipDialog from '../../components/workspace/CanvasMembershipDialog.vue'
import CanvasNameDialog from '../../components/workspace/CanvasNameDialog.vue'
import type { Canvas } from '../../api/types.ts'
import { ask } from '../dialogs.ts'
import type { MembershipTarget } from './membership-actions.ts'

/** Name a new canvas or rename one. Resolves with the id of a canvas it created. */
export const editCanvasName = (canvas?: Canvas) => ask<string>(CanvasNameDialog, { canvas })
/** Choose windows for the canvas being shown. */
export const addWindows = (canvasId: string) => ask<void>(AddWindowsDialog, { canvasId })
/** Choose the background of a canvas, a system canvas included. */
export const editBackground = (canvasId: string) => ask<void>(BackgroundDialog, { canvasId })
/** Choose the canvases a card is on. */
export const chooseCanvases = (target: MembershipTarget) =>
  ask<void>(CanvasMembershipDialog, { target })
