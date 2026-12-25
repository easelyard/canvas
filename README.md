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

Canvas brings your [herdr](https://github.com/herdrdev/herdr) terminals together on a zoomable
workspace in the browser. Use Overview to find a window across machines, or arrange live terminals
alongside notes and files on a canvas. Herdr keeps your processes running when you close the browser.

## Quick start

Canvas runs on Linux, macOS and Windows with Node.js 26.15.1 or newer.

```sh
npm install --global @easelyard/canvas
canvas serve
```

Open <http://127.0.0.1:3010>. On first start Canvas creates the `canvas` account and prints the path
of a private file holding its `initialPassword`. Sign in and change the password from the account
menu. Anyone with access to this account can operate your terminals. Keep the server on loopback
until you have secured remote access.

Start a herdr session and add a machine in **Connections**, then open a window from Overview or
place it on a canvas. See the [documentation](https://canvas.easelyard.com/en/) for remote access,
deployment and configuration.

## Upgrades

Back up the entire data directory before upgrading, keeping the database and files together.
Canvas 1.0 cannot open 0.x data; use a fresh data directory to try it.

## Working from source

Use the Node.js version in [.nvmrc](.nvmrc) and install the
[terminal engine build tools](wasm/ghostty/README.md).

```sh
nvm install
npm ci
npm run build
npm start
```

`npm run check` runs formatting, lint, types, unused code and tests.

## Contributing

Issues are open to everyone. Pull requests are accepted from invited contributors. Report security
problems privately through GitHub's
[vulnerability reporting](https://github.com/easelyard/canvas/security/advisories/new).

## License

[Apache-2.0](LICENSE) · An [Easelyard](https://github.com/easelyard) project.
