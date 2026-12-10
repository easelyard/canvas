# Ghostty VT WebAssembly

Build the Kitty Graphics-enabled WASI module with Zig 0.17.1:

```sh
ZIG=/path/to/zig npm run build:wasm
```

The script fetches Ghostty `vt-1.0.2`, applies the WASI support patch, and writes
`ghostty-vt.wasm` here. The WASM and its upstream license are build outputs and
are ignored by Git. Canvas embeds the module in `dist/canvas.mjs` when building.
