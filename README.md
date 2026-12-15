<p align="center">
  <img src="https://raw.githubusercontent.com/easelyard/canvas/main/web/public/icons/canvas.svg" width="88" height="88" alt="Canvas">
</p>

<h1 align="center">Canvas</h1>

<p align="center">A browser workspace for <a href="https://github.com/herdrdev/herdr">herdr</a> windows on local, SSH and Canvas Connect machines.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@easelyard/canvas"><img src="https://img.shields.io/npm/v/@easelyard/canvas?color=edac79" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@easelyard/canvas"><img src="https://img.shields.io/node/v/@easelyard/canvas" alt="Node.js version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/easelyard/canvas" alt="License"></a>
</p>

Canvas shows every herdr window from your machines on one zoomable surface.
Browse them in the overview, or arrange terminals, notes and files on your own
canvases. A connection is one machine with zero or more runtimes (herdr-core or
herdr); the machine runs one `canvas connect`, and the server reaches it only
through that connection. Canvas speaks the herdr protocols itself; herdr keeps
owning panes, layouts and processes.

Select a runtime under its connection in the sidebar to frame its windows in
Overview. Open **Connections** to manage machines, runtimes, spaces and windows.

## Features

- **Overview** of all windows, grouped by runtime and space, with agent-status
  filters, a minimap and one-window-at-a-time paging.
- **Custom canvases** with draggable terminal references, notes and files,
  synchronized between browsers.
- **Native terminals** mirrored from the server as cells, including mouse,
  clipboard, bracketed paste, pane actions and inline Kitty images.
- **Files and links** from the terminal: `canvas open` previews files, opens
  directories in VS Code Remote SSH and forwards loopback URLs.
- **Uploads** by pasting or dropping files into a terminal.
- **Mobile** read-only previews, fullscreen terminals and an auxiliary keyboard.
- **PWA**, notifications, English and Simplified Chinese.

## Quick start

Canvas requires Node.js 26.8+ on the server and every connected machine.
Run the server on a POSIX host (Linux is tested). Connected machines need
an existing herdr session. SSH uses the login shell's Node.js, falling back to
an installed Node.js 26 via nvm. Run `nvm install 26` if needed.
Local and SSH machines need no network access of their own: SSH uses key
authentication, verified host keys and one reverse OpenSSH Unix-socket forward
that carries `canvas connect`. Canvas Connect machines reach the server's URL
directly and pair with it once.

```sh
npm install --global @easelyard/canvas
canvas serve
```

Open <http://127.0.0.1:3010>. The first start creates the account `canvas` with
a random password and prints the path of the private file holding it
(`initialPassword`). Change the credentials from the account menu after signing in.
For unattended setup, provide `CANVAS_INIT_USERNAME` and `CANVAS_INIT_PASSWORD`
through your supervisor's secret configuration; they apply only when no account exists.

`canvas --help` lists all commands.

## Connections

Add local, SSH or Canvas Connect connections from the Connections panel. SSH accepts an
alias, `user@host` or `ssh://user@host:port`. Each connection lists zero or more
runtimes (herdr-core or herdr). For each runtime you can specify a session or an
absolute socket path on that machine. Leave both blank to use its default.

Saving a Canvas Connect connection shows a pairing URL. Use it once within
10 minutes. Choose **Install command** and copy the command for macOS / Linux
or Windows PowerShell. Run it on the target machine with Node.js 26.8 or newer.
It installs the CLI from the selected server, pairs the machine and runs
`canvas connect` in the foreground. Keep this process running. Ctrl+C stops it.

If the current CLI is already installed, run `canvas connect pair '<url>'` with
the complete URL, then `canvas connect`. Both methods redeem the same code.
The CLI keeps the server prefix for `/api/connect/pair` and `/api/connect`.
Only the CLI receives the machine token. The server stores hashes of both
credentials. To issue a new link, select **Reset pairing URL…** in the
connection menu. This disconnects the machine and revokes its previous
credentials. Pairing a different connection requires an explicit `--replace`.

Each OS user keeps one connection. Running `canvas connect` again takes over
the same connection and the previous foreground exits. Before moving to a
different connection, stop the old foreground or remove its Local or SSH
connection from Canvas. Local and SSH never overwrite a different pairing.
If you deleted the old connection and need to recreate it, move the old
`connect.json` aside privately on that machine (under `$XDG_CONFIG_HOME/canvas`
or `~/.config/canvas` by default) before starting the new connection.

**Settings → Global → CLI → Install command** installs without pairing.
Only run commands from a trusted frontend and server. Use HTTPS for remote
installation. The launcher is written to `~/.local/bin/canvas` on macOS and
Linux or `%USERPROFILE%\.local\bin\canvas.cmd` on Windows. Add the directory
to PATH if needed. Existing unrelated commands are left intact.

| Runtime          | Supports                               |
| ---------------- | -------------------------------------- |
| Herdr TUI        | herdr 0.9.5                            |
| Herdr Core / App | herdr-core 0.1.22 and herdr-app 0.1.17 |

No TUI or desktop app process needs to stay open. For local and SSH connections
the server starts and keeps one `canvas connect` running; a Canvas Connect machine
runs its own. While a browser is open, Canvas follows each machine's changes and
pushes window lists rather than polling.

On Windows, run Canvas Connect as the same user as herdr or herdr-core. Leave
both Session and Socket path empty for the default session. For a named session,
enter just its name. For a custom endpoint, enter the local named pipe or, for
herdr, the absolute API socket path reported by `herdr server`. Canvas derives
the client pipe automatically.

## Terminal commands

Run these inside a connected herdr pane on a machine paired with Canvas. Each
command opens a short-lived command socket to the server; only the foreground
`canvas connect` serves work the server asks for. SSH machines receive Canvas's
own program under `~/.local/share/canvas/cli/` and a `~/.local/bin/canvas`
launcher pointing at it; keep `~/.local/bin` in `PATH`. Every command follows
the server's build: if it runs a different one, it fetches the server's bundle,
verifies and installs it under the managed directory (never over an npm global),
then re-execs.

```sh
canvas open ./report.pdf                # preview or download a file
canvas open ./project                   # open a directory in VS Code Remote SSH
canvas open http://localhost:5173/      # open a loopback URL of that machine
canvas preview ./site                   # serve a static site in the card
canvas capture npm run dev              # show a trusted web app in the card (experimental)
```

Canvas previews DOCX, XLS, XLSX and PPTX files up to 50 MiB in the browser.
Use the original download for exact formatting. For `.ts` and `.mts`, Canvas
checks the content to distinguish TypeScript from MPEG transport streams.
Video playback depends on browser support.

In a terminal nested in both runtimes, `open`, `preview` and `capture` take
`--runtime hc` or `--runtime herdr`.

Pasted or dropped files are uploaded to `~/.local/share/canvas/inbox` on the
terminal's machine and inserted as quoted paths, without pressing Enter. Mixed
text and images can be inserted as Markdown instead.

`capture` injects `PORT` / `CANVAS_CAPTURE_PORT` and waits for an HTTP response;
see `canvas capture --help` for ports, probes and environment options. Captured
apps must support the forwarded subpath.

> [!WARNING]
> Captured applications share the backend origin. Their scripts can reach the
> Canvas page and its session, so capture only code you trust.

## Configuration

| Variable                 | Default                    | Purpose                                     |
| ------------------------ | -------------------------- | ------------------------------------------- |
| `CANVAS_DATA_DIR`        | `~/.local/share/canvas`    | Account, database and files                 |
| `CANVAS_HOST`            | `127.0.0.1`                | Listen address, or a comma-separated list   |
| `CANVAS_PORT`            | `3010`                     | Listen port                                 |
| `CANVAS_ALLOWED_ORIGINS` | Same origin                | Allowed frontend origins                    |
| `CANVAS_INIT_USERNAME`   | `canvas`                   | First-start username                        |
| `CANVAS_INIT_PASSWORD`   | Random                     | First-start password, at least 8 characters |
| `CANVAS_PUBLIC_SSH_HOST` | Listen address or hostname | SSH host advertised for local VS Code links |
| `CANVAS_PUBLIC_SSH_PORT` | `22`                       | SSH port advertised for local VS Code links |

## Diagnostics

- `NODE_DEBUG=canvas:link` logs sockets, channels, messages and acknowledgements;
  `NODE_DEBUG=canvas:connection` logs the connection kept to each machine, and
  `canvas:*` logs both. Lines go to stderr as JSON and carry types, sizes and
  times, never what was typed or shown.
- Problems (a held event loop, a broken tunnel, a replaced terminal socket) are
  Node warnings of type `CanvasWarning`. Silence them with
  `NODE_OPTIONS=--disable-warning=CanvasWarning`.
- The browser's own log is under developer mode in the settings. It stays in
  that browser until it is downloaded.

## Deployment

- An account grants terminal access to every connected machine. Expose Canvas
  only behind TLS, with WebSocket support and unbuffered uploads and SSE.
- Canvas Connect machines reach the server's URL directly; pair each machine with
  its own connection URL.
- A subpath proxy must strip its prefix and send `X-Forwarded-Prefix` and
  `X-Forwarded-Proto`. Preserve the public `Host`, or overwrite `X-Forwarded-Host`
  with it, so captured apps and redirects use the current viewer's endpoint.
- Back up the whole data directory, including the SQLite database and `files/`.
- The frontend can be hosted separately: build it with
  `VITE_CANVAS_BUILTIN_SERVER=false npm run build:web` and add servers by URL.
  HTTPS enables installation as a PWA.
- The standalone CLI delivered to connected machines has no bundled Web files.
  Running `canvas serve` there starts the API and prints a notice. Install
  `@easelyard/canvas` for the full interface or set `CANVAS_STATIC_DIR` to the
  directory containing a built frontend's index.html.

### Optional static site previews

Canvas Web can preview an Asset as a website using
[Easelyard™ Whiteboard](https://github.com/easelyard/whiteboard). The default
build and the npm frontend leave this feature off. File browsing, Markdown,
downloads, `canvas preview` and `canvas capture` work independently.

Deploy Whiteboard on a separate wildcard domain. Allow the frontend origin
with `WHITEBOARD_ANCESTORS` when building that runtime. Then build Canvas Web:

```sh
VITE_CANVAS_WHITEBOARD_ORIGIN='https://{id}.preview.example.net' npm run build:web
```

Use HTTPS. The template belongs to this frontend and applies across the servers
it connects to. Only use a runtime you trust to read a site's files. No public
service is contacted as a fallback. When a configured preview fails, the user
can retry or download the files.

## Development

Use Node.js 26 LTS for development. The build scripts, server and tests run TypeScript
directly in Node. Use explicit extensions for relative imports and erasable TypeScript syntax.

Source builds and tests use Zig 0.17.1 to build the terminal engine on first use. Set
`ZIG` if the executable is outside your PATH.

```sh
nvm install
nvm use
npm ci
npm run server:dev   # backend on 127.0.0.1:3010
npm run dev          # frontend with hot reload
```

Run `npm run check` and `npm run build` before submitting.
Native integration tests use isolated sockets and run when
`CANVAS_TEST_HERDR_SERVER_BINARY` or `CANVAS_TEST_CORE_BINARY` points to an
official herdr or herdr-core executable.

## License

[Apache-2.0](LICENSE)

Canvas is an [Easelyard](https://github.com/easelyard) product.
