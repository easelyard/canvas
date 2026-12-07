/**
 * A window being recorded, as every browser on that window sees it. The server owns the recording;
 * this is what browsers are told about it, over the window's terminal channel like capture state.
 */
export type RecordingMode = 'normal' | 'dashcam'

export interface RecordingDescriptor {
  mode: RecordingMode
  /** Wall-clock milliseconds, when what it holds now began. */
  startedAt: number
  /** Whether input is recorded too, as a red chip says to every viewer. */
  input: boolean
  /** Approximate bytes of the recording so far, for a viewer reading its size. */
  bytes: number
  /** Recording time it has kept so far, for a viewer reading how long it has run. */
  ms: number
  /** The cap is near: a normal recording may go on without one, and stops at the cap if not. */
  nearCap?: boolean
  /** It was told to go on regardless, so only a full disk stops it. */
  unlimited?: boolean
}

/** The recording state of a window: none, a recording, or a dashcam buffer. */
export interface RecordingState {
  type: 'recording'
  recording: RecordingDescriptor | null
}

/** How a recording ended, as the browser that asked is told. */
export type RecordingStop =
  /** Saved as an Asset: its id, its one file's name and that file's content. */
  | { ok: true; asset: { id: string; name: string; hash: string } }
  /** A dashcam stopped without saving. */
  | { ok: true; discarded: true }
  /** There was no such recording to stop or copy. */
  | { ok: false; reason: 'refused' }
