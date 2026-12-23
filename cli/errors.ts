/** A failure the CLI reports as `canvas: <message>`; never server text or socket details. */
export class CanvasError extends Error {}
/** A wrong invocation, reported with exit status 2. */
export class UsageError extends Error {}
