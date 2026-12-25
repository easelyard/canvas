# Canvas

Canvas brings your [herdr](https://github.com/herdrdev/herdr) terminals together on a zoomable
workspace in the browser. Use Overview to find a window across machines, or arrange live terminals
alongside notes and files on a canvas. Herdr keeps your processes running when you close the browser.
Documentation is at [canvas.easelyard.com](https://canvas.easelyard.com/en/).

## Quick start

Canvas runs on Linux, macOS and Windows with a supported Node.js version (26.15.1 or newer):

```sh
npm install --global @easelyard/canvas
canvas serve
```

Open <http://127.0.0.1:3010>. On first start Canvas creates the `canvas` account and prints the path
of a private file holding its `initialPassword`. Sign in and change the password from the account
menu. Keep the server on loopback until you have secured remote access; the
[configuration guide](https://canvas.easelyard.com/en/deployment/configuration/) lists the settings.

Start a herdr session and add a local, SSH or Canvas Connect machine in **Connections**. To see a
terminal, open a window from Overview or place it on a canvas. Picture-in-picture keeps a card in a
floating browser window; it needs a browser with the Document Picture-in-Picture API on HTTPS or
loopback. `canvas automation upload` sends files from an automated terminal to Canvas's inbox
without creating an Asset; within one Connection, read the file directly instead.

## Upgrades

Stop Canvas and back up the entire data directory before upgrading, keeping the database and files
together. Canvas 1.0 cannot open 0.x data and ships no converter: use a fresh data directory to try
1.0 without changing a 0.x installation. Downgrading a database is unsupported.

Within a major version, upgrade directly. To cross a major boundary, first update to the final
release of the older major. A separately hosted frontend must match the server's major version; a
different minor version warns, and patch releases are compatible.

`CANVAS_ALLOWED_TRANSPORTS` limits the transports connections may use (default
`local,ssh,connect`). Disabled connections keep their configuration and cannot connect until
allowed again.

## Working from source

The `main` branch can be ahead of npm. Use the Node.js version in [.nvmrc](.nvmrc) and install the
[terminal engine build tools](wasm/ghostty/README.md).

```sh
nvm install
npm ci
npm run build
npm start
```

`npm run check` runs formatting, lint, types, unused code and all tests; the tests need `python3`.
Native tests against real herdr programs are skipped unless `CANVAS_TEST_CORE_BINARY` names a
herdr-core 0.1.23 binary and `CANVAS_TEST_HERDR_SERVER_BINARY` names a herdr 0.9.5 binary.

To host the frontend apart from a server, build it with
`VITE_CANVAS_BUILTIN_SERVER=false npm run build:web`; add instances in the browser. Optional Asset
website previews need [Easelyard Whiteboard](https://github.com/easelyard/whiteboard) and
`VITE_CANVAS_WHITEBOARD_ORIGIN` set to your trusted runtime template
(`https://{id}.preview.example.net`) at build time.

## Contributing

Issues are open to everyone. Pull requests are accepted from invited contributors. Report security
problems privately through GitHub's
[vulnerability reporting](https://github.com/easelyard/canvas/security/advisories/new). Release
notes on [GitHub Releases](https://github.com/easelyard/canvas/releases) come from `Changelog:`
commit trailers.

## License

[Apache-2.0](LICENSE) · An [Easelyard](https://github.com/easelyard) project.
