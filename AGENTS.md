# Canvas

Single-account terminal canvas for existing herdr windows.

- Use Node.js 26 LTS via nvm, native TypeScript with explicit .ts imports, npm, TypeScript, Vue 3, VueFlow and the cell painter.
- A Connection is one machine (one OS user) with 0..N Runtimes (herdr-core or herdr TUI). Herdr
  owns the native spaces, tabs and panes. A terminal (`cvt_…`) follows one tab in one runtime
  (`cvu_…`). Resolve terminal IDs through Store, including for automation. A failed listing leaves
  the directory intact. Only confirmed closures and complete snapshots retire references.
- The machine runs one `canvas connect`; the server reaches the machine only through it, over the
  `/api/connect` WebSocket: JSON control frames and, for every byte stream (terminal, file, inbox,
  loopback preview), one dial-back WebSocket per stream. No other path reads a machine's files,
  opens its sockets or runs its commands. `server/machine.ts` starts the launcher (Local child,
  `ssh -T -R <sock>:<host>:<port> <target> canvas connect`, or the user's own pair).
- Each Connection has one remote token; a machine belongs to one Canvas instance. The machine's CLI
  always follows the server's CLI build (hash), installed only under the managed directory — never
  over an npm global.
- Canvas is not yet in production use. Keep the implementation clean; do not add compatibility layers or data migrations.
- Never attach tests to real user sessions. Use isolated sockets and synthetic data.
- Place unit tests beside their modules; keep server integration tests in `server/`.
- Keep application code and native tests here; private operational notes and environment E2E live in the owning operations repository.
- Run `npm run check` (format, lint, types, unused code, tests) and `npm run build` before delivery.
- Format with Prettier (`npm run format`); never hand-compress code onto long lines.
- Frontend layout, under `web/src`, by kind as in a Nuxt app: `pages` (routed), `components`,
  `composables` (anything reactive or stateful), `utils` (pure helpers), `stores` (Pinia),
  `plugins` (router, i18n, PWA), `api`, `locales`, `assets` and `types`. Inside `components`,
  `composables` and `utils`, one subfolder per domain (`canvas`, `terminal`, `notes`, `files`,
  `workspace`, `instances`, `notifications`, `settings`); domain-free modules sit at the top.
  `composables/canvas/scene` holds one module per canvas concern, joined by `createCanvasScene`.
- Build UI from stock Nuxt UI components and `i-lucide-*` icons. Write a custom widget only where
  none fits (the terminal, the canvas graph, the mobile key deck).
- Raise notices through `composables/notify`; every notice dismisses itself.
- Have an independent agent review each change for best practices, simplicity and related inconsistencies before delivery.
- Keep credentials and runtime databases outside the checkout.
