// The CLI of a server run from source (not the bundle): plain Node.js starts this file, which
// loads the TypeScript entry through the source's own tsx. Bridge records of such a server name
// it, so a hand-off with nothing but `node <payload>` works.
import { register } from 'tsx/esm/api'

register()
await import('./main.ts')
