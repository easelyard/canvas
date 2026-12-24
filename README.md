<p align="center">
  <img src="https://raw.githubusercontent.com/easelyard/canvas/main/assets/logo.svg" width="128" height="128" alt="">
</p>

<h1 align="center">Easelyard™ Canvas</h1>

<p align="center">A browser workspace for your herdr terminals across machines.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@easelyard/canvas"><img src="https://img.shields.io/npm/v/@easelyard/canvas?style=flat&amp;logo=npm&amp;logoColor=white&amp;color=E87945" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@easelyard/canvas"><img src="https://img.shields.io/npm/dm/@easelyard/canvas?style=flat&amp;logo=npm&amp;logoColor=white&amp;color=E9A56A" alt="Monthly downloads"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/@easelyard/canvas?style=flat&amp;logo=nodedotjs&amp;logoColor=white&amp;color=609966" alt="Node.js version"></a>
  <a href="https://github.com/easelyard/canvas/blob/main/LICENSE"><img src="https://img.shields.io/github/license/easelyard/canvas?style=flat&amp;color=6489B5" alt="Apache-2.0 license"></a>
</p>

<p align="center">
  <a href="https://canvas.easelyard.com/en/">Documentation</a> ·
  <a href="https://canvas.easelyard.com/zh/">中文</a> ·
  <a href="https://canvas.easelyard.com/ja/">日本語</a> ·
  <a href="https://www.npmjs.com/package/@easelyard/canvas">npm</a> ·
  <a href="https://github.com/easelyard/canvas-docs">Docs source</a>
</p>

Canvas brings your [herdr](https://github.com/herdrdev/herdr) terminal windows
together on a zoomable workspace in the browser. Use Overview to find a window
across machines, or arrange live terminals alongside notes and files on a
custom canvas. Herdr keeps your processes running when you close the browser.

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
have secured remote access. The
[configuration guide](https://canvas.easelyard.com/en/deployment/configuration/)
lists the settings, such as the address, the port and the data directory.

To see your first terminal, start a herdr session and add a local machine in
**Connections**. You can also connect a remote machine over SSH.
See the [installation guide](https://canvas.easelyard.com/en/getting-started/installation/)
and [connection guide](https://canvas.easelyard.com/en/connections/).

## Upgrades and server policy

Stop Canvas and back up the entire data directory before upgrading. Keep the
database and files together. Version 1.0 starts a new database format. Existing
0.x data needs a separate conversion. Use a fresh data directory to try 1.0
without changing a 0.x installation. Downgrading a database is unsupported.

Starting with 1.0, upgrade directly within a major version. To cross a major
boundary, first update to the final release of the older major. When hosting
the frontend separately, match the server's major and minor versions. Patch
releases are compatible. Different minor versions trigger a warning, and the
frontend refuses a server with a different major version.

Set `CANVAS_ALLOWED_TRANSPORTS=connect` to allow only paired machines. The
default is `local,ssh,connect`. Disabled connections keep their configuration
and cannot connect until allowed again.

## Working from source

The `main` branch can be ahead of npm. It supports herdr-core and herdr TUI
runtimes on local, SSH and Canvas Connect machines. The server and connected
machines need Node.js 26.15.1 or newer. For development, use the version in
[.nvmrc](.nvmrc) and install the [terminal engine build tools](wasm/ghostty/README.md).

```sh
nvm install
npm ci
npm run build
npm start
```

To host the frontend apart from a server, build it with
`VITE_CANVAS_BUILTIN_SERVER=false npm run build:web`. It then has no server of its
own, and you add your instances in the browser.

To enable optional website previews for Assets, deploy
[Easelyard Whiteboard](https://github.com/easelyard/whiteboard) and set
`VITE_CANVAS_WHITEBOARD_ORIGIN` to your trusted runtime template
(`https://{id}.preview.example.net`) when building the frontend.

## Contributing

Issues are open to everyone. Pull requests are accepted from invited contributors.
Report security problems privately through GitHub's
[vulnerability reporting](https://github.com/easelyard/canvas/security/advisories/new).
Release notes on [GitHub Releases](https://github.com/easelyard/canvas/releases) are generated from
`Changelog:` commit trailers.

## License

[Apache-2.0](LICENSE) · An [Easelyard](https://github.com/easelyard) project.
