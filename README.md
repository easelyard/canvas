# Canvas

Canvas brings your [herdr](https://github.com/herdrdev/herdr) terminals together on a zoomable
workspace in the browser. Use Overview to find a window across machines, or arrange live terminals
alongside notes and files on a canvas. Herdr keeps your processes running when you close the browser.
Documentation is at [canvas.easelyard.com](https://canvas.easelyard.com/en/).

## Quick start

On a POSIX host with Node.js 26 LTS:

```sh
npm install --global @easelyard/canvas
canvas serve
```

Open <http://127.0.0.1:3010>. On first start Canvas creates one account, `canvas`, and prints the
path of a private file holding its `initialPassword`. Sign in and change the password from the
account menu. Keep the server on loopback until you have secured remote access; the
[configuration guide](https://canvas.easelyard.com/en/deployment/configuration/) lists the settings.

Start a herdr session, then add a local or SSH machine in **Connections**. To see a terminal, open a
window from Overview or place it on a canvas. Picture-in-picture keeps a card in a floating browser
window; it needs a browser with the Document Picture-in-Picture API and HTTPS or loopback.
`canvas automation upload` streams files from an automated terminal into Canvas's inbox without
making an Asset; within one Connection, read the file directly instead.

## Upgrades

Stop Canvas and back up the entire data directory before upgrading, keeping the database and files
together. Canvas 1.0 cannot open 0.x data and includes no converter: use a fresh data directory to
try 1.0 without changing a 0.x installation. Downgrading a database is unsupported.

Starting with 1.0, upgrade directly within a major version. To cross a major boundary, first update
to the final release of the older major. A separately hosted frontend must match the server's major
and minor versions; patch releases are compatible, a minor mismatch warns, and a major mismatch
blocks it.

Set `CANVAS_ALLOWED_TRANSPORTS=connect` to allow only paired machines. The default is
`local,ssh,connect`. Disabled connections keep their configuration and cannot connect until allowed
again.

## Working from source

The `main` branch can be ahead of npm. The server and connected machines need Node.js 26.15.1 or
newer; use the version in [.nvmrc](.nvmrc) and install the
[terminal engine build tools](wasm/ghostty/README.md).

```sh
nvm install
npm ci
npm run build
npm start
```

`npm run check` runs formatting, lint, types, unused code and all tests. The tests need `python3`.
Native tests against real herdr programs are skipped unless you set `CANVAS_TEST_CORE_BINARY` to a
herdr-core 0.1.23 binary and `CANVAS_TEST_HERDR_SERVER_BINARY` to a herdr 0.9.5 binary.

To host the frontend apart from a server, build it with
`VITE_CANVAS_BUILTIN_SERVER=false npm run build:web`. It then has no server of its own, and you add
instances in the browser. To enable optional website previews for Assets, deploy
[Easelyard Whiteboard](https://github.com/easelyard/whiteboard) and set
`VITE_CANVAS_WHITEBOARD_ORIGIN` to your trusted runtime template
(`https://{id}.preview.example.net`) when building the frontend.

## Contributing

Issues are open to everyone. Pull requests are accepted from invited contributors. Report security
problems privately through GitHub's
[vulnerability reporting](https://github.com/easelyard/canvas/security/advisories/new). Release
notes on [GitHub Releases](https://github.com/easelyard/canvas/releases) are generated from
`Changelog:` commit trailers.

## License

[Apache-2.0](LICENSE) · An [Easelyard](https://github.com/easelyard) project.
