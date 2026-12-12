// The CLI a server runs from a local connection in source mode (not its bundle): plain Node.js
// starts this file, which loads the TypeScript entry through the source's own tsx. Bridge records name
// it, so a hand-off with nothing but `node <payload>` works.
import { register } from 'tsx/esm/api'

register()
await import('./main.ts')
