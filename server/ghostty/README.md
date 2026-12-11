# libghostty-vt

Canvas builds libghostty-vt 1.0.2 from its upstream source as a WASI module with Kitty Graphics
enabled. The server uses it as its terminal engine and for the cell widths of every grid it sends.

Build it with `npm run build:wasm`. The build collects the upstream notices for the WASI module
and embeds them alongside it in `canvas.mjs`.

The module is instantiated once (`module.ts`). `terminal.ts` binds the functions Canvas uses and
reads layouts and enum values from the module's manifest.

The one-file build (`canvas.mjs`) carries the module inside it, Brotli-compressed
(`server/cli-bundle.ts`), so the CLI a server copies to a machine is whole on its own. Source mode reads the module from `wasm/ghostty/`.
