# Contributing

## Set up

Use Linux or macOS and the Node.js version in [.nvmrc](.nvmrc), and install the
[terminal engine build tools](wasm/ghostty/README.md).

```sh
nvm install
npm ci
npm run server:dev   # the server, on http://127.0.0.1:3010
npm run dev          # the frontend with hot reload, in another terminal
```

Before you open a pull request, run `npm run check` (format, lint, types, unused code, tests)
and `npm run build`. `npm run format` formats the code.

Tests of the two native runtimes are skipped unless these variables name an executable. CI runs
both, with the downloads pinned in [check.yml](.github/workflows/check.yml).

| Variable                          | Program                                                     |
| --------------------------------- | ----------------------------------------------------------- |
| `CANVAS_TEST_CORE_BINARY`         | [herdr-core](https://github.com/herdrdev/herdr-core) 0.1.23 |
| `CANVAS_TEST_HERDR_SERVER_BINARY` | [herdr](https://github.com/herdrdev/herdr) 0.9.5            |

`NODE_DEBUG='canvas:*'` makes the server log its sockets and machine connections.

## How it works

- A Connection is one machine (one OS user) with any number of Runtimes (herdr-core or herdr TUI).
  Herdr owns the native spaces, tabs and panes. A terminal (`cvt_…`) follows one tab in one runtime
  (`cvu_…`), and `store.directory` resolves its ID. A failed listing leaves the directory intact:
  only confirmed closures and complete snapshots retire a terminal.
- Each machine runs one `canvas connect`, and the server reaches the machine only through it, over
  the `/api/connect` WebSocket: JSON control frames, and one WebSocket dialled back for each byte
  stream (terminal, file, inbox, loopback preview). `server/machine.ts` starts it as a local child,
  over `ssh -T -R`, or leaves it to the user's own pairing.
- Each Connection has one token, and a machine belongs to one Canvas instance. The machine's CLI
  always follows the server's build. It is installed only under Canvas's own directory, never over
  a global npm package.

## Layout

| Folder    | Content                                                               |
| --------- | --------------------------------------------------------------------- |
| `server/` | The Node server: HTTP routes, stored state, machine links, recordings |
| `cli/`    | The `canvas` command, including the program that runs on each machine |
| `shared/` | Types, limits and rules that the server, CLI and browser agree on     |
| `web/`    | The Vue frontend                                                      |
| `wasm/`   | The terminal engine the server embeds                                 |
| `skills/` | Instructions for coding agents, printed by `canvas skills`            |

`web/src` is ordered by kind, as in a Nuxt app: `pages` (routed), `components`, `composables`
(reactive or shared state), `utils` (everything else), `stores` (Pinia), `plugins`, `api`,
`locales`, `assets` and `types`. A util imports at most types from `composables` and `stores`.
Components, composables and utils have one folder per domain, and modules without a domain sit at
the top:

- `canvas`: the stage, its header, the cards' shared shell, layout and camera.
  `composables/canvas/scene` has one module per concern of a canvas, joined by `createCanvasScene`.
- `terminal`, `notes`, `files`: one kind of card each, with its dialogs. `files` includes Assets.
- `feature`: the parts every Feature page is built from. `automation` and `devices` are Features.
- `connections`: the machines panel. `instances`: sign-in, accounts and links between instances.
- `workspace`: the sidebar, the window picker, canvas membership and backgrounds.
- `notifications`, `settings`.

## Conventions

- Prefer the simplest code that is correct. Canvas has no compatibility layers or data migrations
  before 1.0.
- Derive state with `computed`, and act in event handlers. Use a watcher only to keep something
  outside Vue in step.
- Keep `.vue` files to their template and wiring. Logic with a life of its own is a composable.
- Build the interface from [Nuxt UI](https://ui.nuxt.com) components and `i-lucide-*` icons. Write
  a widget only where none fits, such as the terminal, the canvas and the phone keyboard.
- Show notices through `composables/notify`.
- Put a unit test beside its module, and server integration tests in `server/`. Use isolated
  sockets and synthetic data, never a real session.
- Prefix commit subjects with `feat:`, `fix:`, `refactor:`, `test:`, `docs:` or `chore:`, and say
  in the body why the change is needed.
