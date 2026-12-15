<p align="center">
  <img src="https://raw.githubusercontent.com/easelyard/canvas/main/web/public/icons/canvas.svg" width="88" height="88" alt="">
</p>

# Canvas

Canvas brings your [herdr](https://github.com/herdrdev/herdr) terminal windows
together on a zoomable workspace in the browser. Use Overview to find a window
across machines, or arrange live terminals alongside notes and files on a
custom canvas. Herdr keeps your processes running when you close the browser.

[Documentation](https://canvas.easelyard.com/en/) ·
[中文](https://canvas.easelyard.com/zh/) ·
[日本語](https://canvas.easelyard.com/ja/) ·
[npm](https://www.npmjs.com/package/@easelyard/canvas) ·
[Documentation source](https://github.com/easelyard/canvas-docs)

## Quick start

On a POSIX host with Node.js 26 LTS, install the latest published release.

```sh
npm install --global @easelyard/canvas
canvas serve
```

Open <http://127.0.0.1:3010>. On first start, Canvas creates a single account
named `canvas` and prints the path to a private file containing `initialPassword`.
Sign in and change the password from the account menu. Anyone with access to
this account can operate your terminals. Keep the server on loopback until you
have secured remote access.

To see your first terminal, start a herdr session and add a local machine in
**Connections**. You can also connect a remote machine over SSH.
See the [installation guide](https://canvas.easelyard.com/en/getting-started/installation/)
and [connection guide](https://canvas.easelyard.com/en/connections/).

## Working from source

The `main` branch can be ahead of npm. It supports herdr-core and herdr TUI
runtimes on local, SSH and Canvas Connect machines. The server and connected
machines need Node.js 26.8 or newer. For development, use the version in
[.nvmrc](.nvmrc) and install the [terminal engine build tools](wasm/ghostty/README.md).

```sh
nvm install
npm ci
npm run build
npm start
```

For hot reload, run `npm run server:dev` and `npm run dev` in separate terminals.
Run `npm run check` before submitting changes. For isolated native integration
tests, set `CANVAS_TEST_CORE_BINARY` or `CANVAS_TEST_HERDR_SERVER_BINARY`
to the corresponding executable.

To enable optional website previews for Assets, deploy
[Easelyard Whiteboard](https://github.com/easelyard/whiteboard) and set
`VITE_CANVAS_WHITEBOARD_ORIGIN` to your trusted runtime template
(`https://{id}.preview.example.net`) when building the frontend.

## License

[Apache-2.0](LICENSE) · An [Easelyard](https://github.com/easelyard) project.
